<script lang="ts">
	import Alert from '#lib/components/Alert.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatIban } from '#lib/domain/bank-matching.ts';
	import { formatCentsPlain } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const context = $derived(data.context);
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
			werden aus dem Bankabgleich vorgeschlagen. Prüfe alle IBANs, Beträge und Mandatsdaten vor dem Hochladen
			im Online-Banking.
		</p>
	</Alert>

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
			{#if context.payouts.length === 0}
				<p class="muted">
					Keine offenen Betriebskosten-Guthaben oder Kautionsauszahlungen gefunden.
				</p>
			{:else}
				<form method="POST" action="/bank/sepa/export" class="card sepa-form">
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
								{#each context.payouts as row (row.key)}
									<tr>
										<td>
											<input
												type="checkbox"
												name="selected"
												value={row.key}
												checked={Boolean(row.recipientIban)}
												aria-label="{row.label} auswählen"
											/>
											<input type="hidden" name="bic:{row.key}" value={row.recipientBic} />
										</td>
										<td>
											<strong>
												{row.kind === 'statement_credit' ? 'BK-Guthaben' : 'Kautionsauszahlung'}
											</strong>
											<span class="muted small block">{row.label}</span>
											{#if row.date}
												<span class="muted small block">{formatDate(row.date)}</span>
											{/if}
										</td>
										<td>
											<input
												name="name:{row.key}"
												value={row.recipientName}
												aria-label="Empfängername für {row.label}"
											/>
										</td>
										<td>
											<input
												name="iban:{row.key}"
												value={row.recipientIban}
												placeholder="DE..."
												aria-label="Empfänger-IBAN für {row.label}"
											/>
										</td>
										<td class="number">
											<input
												class="amount-input"
												name="amount:{row.key}"
												inputmode="decimal"
												value={formatCentsPlain(row.amountCents)}
												aria-label="Betrag für {row.label}"
											/>
											<span class="muted small block"><Money cents={row.amountCents} /></span>
										</td>
										<td>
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
						<button type="submit">
							<Icon name="download" size={16} /> SEPA-Überweisung (pain.001 XML) herunterladen
						</button>
					</div>
				</form>
			{/if}
		</section>
	{:else}
		<section aria-labelledby="sepa-debit-heading">
			<h3 id="sepa-debit-heading">Monatlicher Mieteinzug (Basis-Lastschrift / CORE)</h3>
			{#if context.debits.length === 0}
				<p class="muted">Keine laufenden Mietverträge mit positiver Monatsmiete gefunden.</p>
			{:else}
				<form method="POST" action="/bank/sepa/export" class="card sepa-form">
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

					<div class="table-wrap">
						<table class="table">
							<thead>
								<tr>
									<th>Auswahl</th>
									<th>Mietvertrag</th>
									<th>Mieter-IBAN</th>
									<th class="number">Betrag (EUR)</th>
									<th>Mandatsreferenz &amp; Datum</th>
									<th>Verwendungszweck</th>
								</tr>
							</thead>
							<tbody>
								{#each context.debits as row (row.leaseId)}
									<tr>
										<td>
											<input
												type="checkbox"
												name="selected"
												value={row.leaseId}
												checked={Boolean(row.debtorIban)}
												aria-label="{row.label} auswählen"
											/>
											<input type="hidden" name="bic:{row.leaseId}" value={row.debtorBic} />
											<input type="hidden" name="name:{row.leaseId}" value={row.debtorName} />
										</td>
										<td>
											<strong>{row.label}</strong>
											<span class="muted small block">{row.debtorName}</span>
										</td>
										<td>
											<input
												name="iban:{row.leaseId}"
												value={row.debtorIban}
												placeholder="DE..."
												aria-label="Mieter-IBAN für {row.label}"
											/>
										</td>
										<td class="number">
											<input
												class="amount-input"
												name="amount:{row.leaseId}"
												inputmode="decimal"
												value={formatCentsPlain(row.amountCents)}
												aria-label="Betrag für {row.label}"
											/>
											<span class="muted small block"><Money cents={row.amountCents} /></span>
										</td>
										<td>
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
										<td>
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
						<button type="submit">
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
