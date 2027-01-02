<script lang="ts">
	import Alert from '#lib/components/Alert.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatIban } from '#lib/domain/bank-matching.ts';
	import { formatCentsPlain, parseCents } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const context = $derived(data.context);
	const creditRows = $derived(context?.payouts ?? []);
	const debitRows = $derived(context?.debits ?? []);
	const hasDepositRefunds = $derived(creditRows.some((row) => row.kind === 'deposit_refund'));

	let selected = $state<Record<string, boolean>>({});
	let amounts = $state<Record<string, string>>({});
	let submitError = $state<string | null>(null);
	let submitting = $state(false);

	$effect(() => {
		const mode = data.mode;
		const rows = mode === 'credit' ? creditRows : debitRows;
		const nextSelected: Record<string, boolean> = {};
		const nextAmounts: Record<string, string> = {};
		for (const row of rows) {
			if ('key' in row) {
				// Never pre-select deposit refunds to guard against double payouts.
				nextSelected[row.key] =
					row.kind === 'statement_credit' &&
					row.payoutStatus === 'open' &&
					Boolean(row.recipientIban);
				nextAmounts[row.key] = formatCentsPlain(row.amountCents);
			} else {
				nextSelected[row.leaseId] = Boolean(row.debtorIban);
				nextAmounts[row.leaseId] = formatCentsPlain(row.amountCents);
			}
		}
		selected = nextSelected;
		amounts = nextAmounts;
		submitError = null;
	});

	const rowKeys = $derived(
		data.mode === 'credit' ? creditRows.map((row) => row.key) : debitRows.map((row) => row.leaseId)
	);
	const selectedCount = $derived(rowKeys.filter((key) => selected[key]).length);
	const allSelected = $derived(rowKeys.length > 0 && selectedCount === rowKeys.length);
	const selectedSumCents = $derived.by(() => {
		let sum = 0;
		for (const key of rowKeys) {
			if (!selected[key]) continue;
			const parsed = parseCents(amounts[key] ?? '');
			if (parsed !== undefined && parsed > 0) sum += parsed;
		}
		return sum;
	});

	function toggleAll(checked: boolean) {
		const next: Record<string, boolean> = {};
		for (const key of rowKeys) next[key] = checked;
		selected = next;
	}

	async function handleExport(event: SubmitEvent) {
		event.preventDefault();
		const form = event.currentTarget as HTMLFormElement;
		submitError = null;
		submitting = true;
		try {
			const response = await fetch(form.action, {
				method: 'POST',
				body: new FormData(form),
				headers: { Accept: 'application/json' }
			});
			if (!response.ok) {
				let message = 'SEPA-XML konnte nicht erstellt werden. Prüfe deine Eingaben.';
				try {
					const body = (await response.json()) as { message?: string };
					if (body.message) message = body.message;
				} catch {
					// Keep generic message when server did not return JSON.
				}
				submitError = message;
				return;
			}
			const blob = await response.blob();
			const disposition = response.headers.get('Content-Disposition') ?? '';
			const match = /filename="([^"]+)"/.exec(disposition);
			const filename = match ? match[1] : 'sepa-export.xml';
			const url = URL.createObjectURL(blob);
			const link = document.createElement('a');
			link.href = url;
			link.download = filename;
			document.body.append(link);
			link.click();
			link.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch {
			submitError = 'Verbindung zum Server fehlgeschlagen. Bitte versuche es erneut.';
		} finally {
			submitting = false;
		}
	}
</script>

<h2 class="visually-hidden">SEPA-XML</h2>

{#if data.ownerOnly}
	<Alert tone="info">
		<p>
			Der SEPA-XML-Export enthält Bankverbindungen und steht nur dem Kontoinhaber zur Verfügung.
		</p>
	</Alert>
{:else if !context || context.accounts.length === 0}
	<EmptyState
		title="Noch keine Bankverbindung"
		text="Lege zuerst eine eigene Bankverbindung mit IBAN an, bevor du SEPA-Dateien für Überweisungen oder Lastschriften erzeugst."
	>
		<a class="button" href="/bank/konten?neu">Bankverbindung anlegen</a>
	</EmptyState>
{:else}
	<nav class="toolbar" aria-label="SEPA-Exportart">
		<a
			href="/bank/sepa"
			class="button {data.mode === 'credit' ? '' : 'secondary'} small"
			aria-current={data.mode === 'credit' ? 'page' : undefined}
		>
			Überweisungen (pain.001)
		</a>
		<a
			href="/bank/sepa?art=lastschrift"
			class="button {data.mode === 'debit' ? '' : 'secondary'} small"
			aria-current={data.mode === 'debit' ? 'page' : undefined}
		>
			Lastschriften (pain.008)
		</a>
	</nav>

	<Alert role="note">
		<p>
			Erzeugte Dateien entsprechen dem ISO-20022-Standard (<code>pain.001.001.09</code> für
			Überweisungen, <code>pain.008.001.08</code> für Basis-Lastschriften / CORE). Bekannte Mieter-IBANs
			werden aus dem letzten Zahlungseingang vorgeschlagen – die BIC wird beim Export automatisch neu
			aus der IBAN ermittelt. Prüfe alle IBANs, Beträge und Mandatsdaten vor dem Hochladen im Online-Banking.
		</p>
	</Alert>

	{#if submitError}
		<Alert tone="danger">
			<p>{submitError}</p>
		</Alert>
	{/if}

	{#if data.mode === 'credit'}
		<section aria-labelledby="sepa-credit-heading">
			<h3 id="sepa-credit-heading">Auszahlungen (Betriebskosten-Guthaben &amp; Kautionen)</h3>
			{#if context.statementFilter}
				<p class="small muted">
					Gefiltert auf Abrechnung {formatDate(context.statementFilter.periodStart)} –
					{formatDate(context.statementFilter.periodEnd)}.
					<a href="/bank/sepa">Alle offenen Auszahlungen anzeigen</a>
				</p>
			{/if}
			{#if hasDepositRefunds}
				<Alert tone="warning" role="note">
					<p>
						Prüfe vor dem Auswählen, ob die Kautionsrückzahlung noch nicht überwiesen wurde.
						Kautionsauszahlungen sind deshalb standardmäßig nicht angehakt.
					</p>
				</Alert>
			{/if}
			{#if creditRows.length === 0}
				<p class="muted">
					Keine offenen Betriebskosten-Guthaben oder Kautionsauszahlungen gefunden.
				</p>
			{:else}
				<form
					method="POST"
					action="/bank/sepa/export"
					class="card sepa-form"
					onsubmit={handleExport}
				>
					<input type="hidden" name="kind" value="credit" />
					<div class="sepa-head">
						<Field label="Auftraggeberkonto">
							<select name="bankAccountId" required>
								{#each context.accounts as account (account.id)}
									<option value={account.id}>
										{account.name} · {formatIban(account.iban)}
									</option>
								{/each}
							</select>
						</Field>
						<Field label="Ausführungsdatum">
							<input
								type="date"
								name="executionDate"
								min={context.today}
								value={context.defaultExecutionDate}
								required
							/>
						</Field>
						<Field label="Buchungsart">
							<select name="batchBooking">
								<option value="true">Sammelbuchung (empfohlen)</option>
								<option value="false">Einzelbuchungen</option>
							</select>
						</Field>
					</div>

					<div class="sepa-summary small">
						<label class="select-all">
							<input
								type="checkbox"
								checked={allSelected}
								onchange={(event) => toggleAll(event.currentTarget.checked)}
							/>
							Alle auswählen
						</label>
						<span class="muted">
							Ausgewählt: <strong>{selectedCount}</strong> von {creditRows.length} · Summe:
							<strong><Money cents={selectedSumCents} /></strong>
						</span>
					</div>

					<div class="table-wrap">
						<table class="table">
							<thead>
								<tr>
									<th>Auswahl</th>
									<th>Posten</th>
									<th>Empfänger</th>
									<th>Empfänger-IBAN</th>
									<th class="number">Betrag (EUR)</th>
									<th>Verwendungszweck</th>
								</tr>
							</thead>
							<tbody>
								{#each creditRows as row (row.key)}
									<tr>
										<td data-label="Auswahl">
											<input
												type="checkbox"
												name="selected"
												value={row.key}
												bind:checked={selected[row.key]}
												aria-label="{row.label} auswählen"
											/>
										</td>
										<td data-label="Posten">
											<strong>
												{row.kind === 'statement_credit' ? 'BK-Guthaben' : 'Kautionsauszahlung'}
											</strong>
											<span class="muted small block">{row.label}</span>
											{#if row.date}
												<span class="muted small block">{formatDate(row.date)}</span>
											{/if}
											{#if row.payoutStatus === 'possibly_paid' && row.matchedBankDate}
												<span class="small block">
													Mögliche Auszahlung am {formatDate(row.matchedBankDate)} erkannt – bitte prüfen
												</span>
											{/if}
										</td>
										<td data-label="Empfänger">
											<input
												name="name:{row.key}"
												value={row.recipientName}
												aria-label="Empfängername für {row.label}"
											/>
										</td>
										<td data-label="Empfänger-IBAN">
											<input
												name="iban:{row.key}"
												value={row.recipientIban}
												placeholder="DE..."
												aria-label="Empfänger-IBAN für {row.label}"
											/>
											{#if row.ibanSource === 'last_payment'}
												<span class="muted small block">
													Aus letztem Zahlungseingang – bitte prüfen
												</span>
											{:else if row.ibanSource === 'settlement'}
												<span class="muted small block">
													Aus Kautionsabrechnung – bitte prüfen
												</span>
											{/if}
										</td>
										<td class="number" data-label="Betrag (EUR)">
											<input
												class="amount-input"
												name="amount:{row.key}"
												inputmode="decimal"
												bind:value={amounts[row.key]}
												aria-label="Betrag für {row.label}"
											/>
											<span class="muted small block"><Money cents={row.amountCents} /></span>
										</td>
										<td data-label="Verwendungszweck">
											<input
												name="purpose:{row.key}"
												value={row.purpose}
												maxlength={140}
												aria-label="Verwendungszweck für {row.label}"
											/>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>

					<div class="form-actions">
						<button type="submit" disabled={submitting}>
							<Icon name="download" size={16} /> SEPA-Überweisung (pain.001 XML) herunterladen
						</button>
					</div>
				</form>
			{/if}
		</section>
	{:else}
		<section aria-labelledby="sepa-debit-heading">
			<h3 id="sepa-debit-heading">Monatlicher Mieteinzug (Basis-Lastschrift / CORE)</h3>
			{#if debitRows.length === 0}
				<p class="muted">Keine laufenden Mietverträge mit positiver Monatsmiete gefunden.</p>
			{:else}
				<Alert tone="warning" role="note">
					<p>
						<strong>Vorabinformation &amp; Einreichungsfrist:</strong> Informiere den Mieter vorab über
						Betrag, Einzugsdatum, Gläubiger-ID und Mandatsreferenz (SEPA Pre-Notification). Banken verlangen
						die Einreichung von Basis-Lastschriften in der Regel spätestens einen TARGET2-Bankarbeitstag
						vor Fälligkeit (D-1).
					</p>
				</Alert>
				<form
					method="POST"
					action="/bank/sepa/export"
					class="card sepa-form"
					onsubmit={handleExport}
				>
					<input type="hidden" name="kind" value="debit" />
					<div class="sepa-head">
						<Field label="Empfängerkonto">
							<select name="bankAccountId" required>
								{#each context.accounts as account (account.id)}
									<option value={account.id}>
										{account.name} · {formatIban(account.iban)}
									</option>
								{/each}
							</select>
						</Field>
						<Field
							label="Gläubiger-ID"
							hint="Deine SEPA-Gläubiger-Identifikationsnummer von der Bundesbank."
						>
							<input name="creditorId" placeholder="z. B. DE98ZZZ09999999999" required />
						</Field>
						<Field label="Einzugsdatum">
							<input
								type="date"
								name="executionDate"
								min={context.today}
								value={context.defaultExecutionDate}
								required
							/>
						</Field>
						<Field label="Sequenzart">
							<select name="sequenceType">
								<option value="RCUR">RCUR (Folgelastschrift)</option>
								<option value="FRST">FRST (Erstlastschrift)</option>
								<option value="OOFF">OOFF (Einmallastschrift)</option>
							</select>
						</Field>
						<Field label="Buchungsart">
							<select name="batchBooking">
								<option value="true">Sammelbuchung (empfohlen)</option>
								<option value="false">Einzelbuchungen</option>
							</select>
						</Field>
					</div>

					<p class="small muted mandate-hint">
						Die vorgeschlagenen Werte für Mandatsreferenz und Mandatsdatum sind Platzhalter und
						müssen exakt mit dem unterschriebenen SEPA-Lastschriftmandat übereinstimmen.
					</p>

					<div class="sepa-summary small">
						<label class="select-all">
							<input
								type="checkbox"
								checked={allSelected}
								onchange={(event) => toggleAll(event.currentTarget.checked)}
							/>
							Alle auswählen
						</label>
						<span class="muted">
							Ausgewählt: <strong>{selectedCount}</strong> von {debitRows.length} · Summe:
							<strong><Money cents={selectedSumCents} /></strong>
						</span>
					</div>

					<div class="table-wrap">
						<table class="table">
							<thead>
								<tr>
									<th>Auswahl</th>
									<th>Mietvertrag</th>
									<th>Zahlungspflichtiger</th>
									<th>Mieter-IBAN</th>
									<th class="number">Betrag (EUR)</th>
									<th>Mandatsreferenz &amp; Datum</th>
									<th>Verwendungszweck</th>
								</tr>
							</thead>
							<tbody>
								{#each debitRows as row (row.leaseId)}
									<tr>
										<td data-label="Auswahl">
											<input
												type="checkbox"
												name="selected"
												value={row.leaseId}
												bind:checked={selected[row.leaseId]}
												aria-label="{row.label} auswählen"
											/>
										</td>
										<td data-label="Mietvertrag">
											<strong>{row.label}</strong>
										</td>
										<td data-label="Zahlungspflichtiger">
											<input
												name="name:{row.leaseId}"
												value={row.debtorName}
												aria-label="Zahlungspflichtiger für {row.label}"
											/>
										</td>
										<td data-label="Mieter-IBAN">
											<input
												name="iban:{row.leaseId}"
												value={row.debtorIban}
												placeholder="DE..."
												aria-label="Mieter-IBAN für {row.label}"
											/>
											{#if row.ibanSource === 'last_payment'}
												<span class="muted small block">
													Aus letztem Zahlungseingang – bitte prüfen
												</span>
											{/if}
										</td>
										<td class="number" data-label="Betrag (EUR)">
											<input
												class="amount-input"
												name="amount:{row.leaseId}"
												inputmode="decimal"
												bind:value={amounts[row.leaseId]}
												aria-label="Betrag für {row.label}"
											/>
											<span class="muted small block"><Money cents={row.amountCents} /></span>
										</td>
										<td data-label="Mandatsreferenz & Datum">
											<div class="mandate-fields">
												<input
													name="mandateId:{row.leaseId}"
													value={row.mandateId}
													maxlength={35}
													aria-label="Mandatsreferenz für {row.label}"
												/>
												<input
													type="date"
													name="mandateDate:{row.leaseId}"
													value={row.mandateSignedDate}
													aria-label="Mandatsdatum für {row.label}"
												/>
											</div>
										</td>
										<td data-label="Verwendungszweck">
											<input
												name="purpose:{row.leaseId}"
												value={row.purpose}
												maxlength={140}
												aria-label="Verwendungszweck für {row.label}"
											/>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>

					<div class="form-actions">
						<button type="submit" disabled={submitting}>
							<Icon name="download" size={16} /> SEPA-Lastschrift (pain.008 XML) herunterladen
						</button>
					</div>
				</form>
			{/if}
		</section>
	{/if}
{/if}

<style>
	.sepa-form {
		display: grid;
		gap: 1.25rem;
	}
	.sepa-head {
		display: grid;
		gap: 0.75rem 1rem;
		grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
	}
	.sepa-summary {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
	}
	.select-all {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		cursor: pointer;
	}
	.mandate-hint {
		margin: 0;
	}
	.mandate-fields {
		display: grid;
		gap: 0.35rem;
	}
	.amount-input {
		width: 7rem;
		text-align: right;
	}
	.block {
		display: block;
	}
	.table input:not([type='checkbox']) {
		min-width: 9rem;
	}
	.table .amount-input {
		min-width: 6.5rem;
	}
</style>
