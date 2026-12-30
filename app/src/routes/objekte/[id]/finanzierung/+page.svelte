<script lang="ts">
	import { page } from '$app/state';
	import Badge from '#lib/components/Badge.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import type { LoanStatus } from '#lib/domain/loans.ts';
	import { formatCentsPlain } from '#lib/money.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const base = $derived(`/objekte/${data.property.id}/finanzierung`);
	const opened = $derived(
		data.loans.find((row) => row.id === page.url.searchParams.get('bearbeiten'))
	);
	const refinancing = $derived(
		!opened
			? data.loans.find(
					(row) =>
						row.id === page.url.searchParams.get('anschluss') &&
						!row.successorId &&
						row.settledDate === null
				)
			: undefined
	);
	const dialogOpen = $derived(
		page.url.searchParams.has('neu') || Boolean(opened) || Boolean(refinancing)
	);
	const dialogKey = $derived(
		opened ? `edit-${opened.id}` : refinancing ? `refinance-${refinancing.id}` : 'new'
	);
	const values = $derived(form?.values);
	const errors = $derived(form?.errors);

	const statusMeta: Record<
		LoanStatus,
		{ label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }
	> = {
		active: { label: 'Aktiv', tone: 'success' },
		upcoming: { label: 'Geplant', tone: 'info' },
		refinanced: { label: 'Abgelöst', tone: 'neutral' },
		repaid: { label: 'Vollständig getilgt', tone: 'success' },
		settled: { label: 'Vorzeitig abgelöst', tone: 'neutral' },
		fixation_ended: { label: 'Zinsbindung beendet', tone: 'warning' }
	};

	/** Predecessor options when creating or editing a loan (excludes self, descendants, settled or already replaced loans). */
	const predecessorOptions = $derived.by(() => {
		const descendants: string[] = [];
		if (opened) {
			let cursor: string | null = opened.successorId;
			while (cursor && !descendants.includes(cursor)) {
				const current: string = cursor;
				descendants.push(current);
				cursor = data.loans.find((row) => row.id === current)?.successorId ?? null;
			}
		}
		return data.loans.filter(
			(row) =>
				row.id !== opened?.id &&
				!descendants.includes(row.id) &&
				row.settledDate === null &&
				(!row.successorId || row.successorId === opened?.id)
		);
	});

	const isHistorical = (status: LoanStatus) =>
		status === 'refinanced' || status === 'settled' || status === 'repaid';

	const canRefinance = (loan: (typeof data.loans)[number]) =>
		data.role !== 'viewer' &&
		!loan.successorId &&
		loan.settledDate === null &&
		(loan.atEnd === null || loan.atEnd > 0);
</script>

<h2 class="visually-hidden">Finanzierung</h2>
{#if data.loans.length === 0}
	<EmptyState
		title="Noch kein Darlehen"
		text="Erfasse hier die Darlehen des Objekts, um die Restschuld und den nächsten Termin zur Anschlussfinanzierung zu sehen."
	/>
	{#if data.property.loanAmount !== null}
		<p>
			Unter Rendite ist bisher eine Darlehenssumme von <Money cents={data.property.loanAmount} /> eingetragen.
			Mit dem ersten Darlehen gilt dort stattdessen die Summe der erfassten Darlehen.
		</p>
	{/if}
{:else}
	{#if data.totals && data.totals.principal > 0}
		<ul class="tiles summary-tiles" aria-label="Finanzierung gesamt">
			<li class="card tile">
				<span class="value"><Money cents={data.totals.principal} /></span>
				<span class="label">Ursprüngliche Darlehenssumme</span>
				{#if data.totals.refinancingPrincipal > 0 || data.totals.currentPrincipal !== data.totals.principal}
					<span class="note">
						laufende Perioden: <Money cents={data.totals.currentPrincipal} />
					</span>
				{/if}
			</li>
			<li class="card tile">
				<span class="value">
					{#if data.totals.remaining !== null}
						<Money cents={data.totals.remaining} />
					{:else}
						–
					{/if}
				</span>
				<span class="label">Aktuelle Restschuld</span>
				<span class="note">
					{data.totals.remaining !== null
						? `geschätzt am ${formatDate(data.today)}`
						: 'Zinsbindung mindestens eines Darlehens beendet'}
				</span>
			</li>
			<li class="card tile">
				<span class="value">
					{#if data.totals.repaid !== null}
						<Money cents={data.totals.repaid} />
					{:else}
						–
					{/if}
				</span>
				<span class="label">Bereits getilgt</span>
				<span class="note">seit Darlehensbeginn</span>
			</li>
		</ul>
	{/if}

	<div class="table-wrap">
		<table class="table" aria-label="Darlehen">
			<thead>
				<tr>
					<th>Bank</th>
					<th>Status</th>
					<th>Auszahlung</th>
					<th class="num">Betrag</th>
					<th class="num">Sollzins p. a.</th>
					<th class="num">Rate im Monat</th>
					<th class="num">Restschuld heute</th>
					<th>Zinsbindung bis</th>
					<th class="num">Restschuld am Ende</th>
					{#if data.role !== 'viewer'}<th>Aktion</th>{/if}
				</tr>
			</thead>
			<tbody>
				{#each data.loans as loan (loan.id)}
					<tr id="darlehen-{loan.id}" class={isHistorical(loan.status) ? 'historical' : undefined}>
						<td>
							<div class={['loan-name', loan.periodIndex > 0 && 'followup']}>
								{#if loan.periodIndex > 0}
									<span class="chain-arrow" aria-hidden="true">↳</span>
									<span class="visually-hidden">Anschlussfinanzierung: </span>
								{/if}
								<span>
									{#if data.role === 'viewer'}
										{loan.bank}
									{:else}
										<a href="?bearbeiten={loan.id}" data-sveltekit-reset="false">{loan.bank}</a>
									{/if}
									{#if loan.periodIndex > 0}
										<span class="muted small sub">Anschlussfinanzierung</span>
									{/if}
									{#if loan.successorDate && loan.status === 'active'}
										<span class="muted small sub">
											Anschlussfinanzierung ab {formatDate(loan.successorDate)}
										</span>
									{/if}
								</span>
							</div>
						</td>
						<td>
							<Badge
								tone={statusMeta[loan.status].tone}
								title={loan.status === 'refinanced' && loan.successorDate
									? `Durch Anschlussfinanzierung am ${formatDate(loan.successorDate)} abgelöst`
									: loan.status === 'settled' && loan.settledDate
										? `Vorzeitig abgelöst am ${formatDate(loan.settledDate)}`
										: undefined}
							>
								{statusMeta[loan.status].label}
							</Badge>
						</td>
						<td>{formatDate(loan.disbursementDate)}</td>
						<td class="number"><Money cents={loan.principal} /></td>
						<td class="number">{String(loan.annualRate).replace('.', ',')} %</td>
						<td class="number"><Money cents={loan.payment} /></td>
						<td class="number">
							{#if loan.status === 'active' && loan.balance !== null}
								<Money cents={loan.balance} />
							{:else if loan.status === 'repaid' || loan.status === 'settled'}
								<Money cents={0} />
							{:else if loan.status === 'refinanced' && loan.successorDate}
								<span class="muted small">am {formatDate(loan.successorDate)}</span>
							{:else if loan.status === 'upcoming'}
								<span class="muted">–</span>
							{:else}
								<span class="muted">Unbekannt</span>
							{/if}
						</td>
						<td>{formatDate(loan.fixedUntilDate)}</td>
						<td class="number">
							{#if (loan.settledDate && loan.settledDate < loan.fixedUntilDate) || (loan.successorDate && loan.successorDate < loan.fixedUntilDate)}
								<span class="muted">–</span>
							{:else if loan.atEnd !== null}
								<Money cents={loan.atEnd} />
							{:else}
								<span class="muted">–</span>
							{/if}
						</td>
						{#if data.role !== 'viewer'}
							<td>
								{#if canRefinance(loan)}
									<a href="?anschluss={loan.id}" data-sveltekit-reset="false"
										>Anschlussfinanzierung</a
									>
								{/if}
							</td>
						{/if}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="muted small">
		Die Restschuld ist eine Schätzung bis zum Ende der Zinsbindung. Die erste Rate fällt einen Monat
		nach Auszahlung an, danach monatlich am Auszahlungstag oder am Monatsende. Sondertilgungen sind
		nicht berücksichtigt.
	</p>
{/if}
<p>
	Für den <a href="/auswertung/rendite?objekt={data.property.id}">Cashflow</a> zählen deine
	Buchungen. Die tatsächlichen Jahreszinsen trägst du unter
	<a href="/objekte/{data.property.id}/steuer">Steuer</a> ein.
</p>

{#if dialogOpen}
	{#key dialogKey}
		<FormDialog
			title={opened
				? 'Darlehen bearbeiten'
				: refinancing
					? 'Anschlussfinanzierung anlegen'
					: 'Darlehen anlegen'}
			action="?/save"
			close={base}
			deleteAction={opened ? '?/delete' : undefined}
			deleteMessage={opened?.successorId
				? 'Darlehen löschen? Die verknüpfte Anschlussfinanzierung sowie Buchungen und Steuerangaben bleiben erhalten.'
				: 'Darlehen löschen? Buchungen und Steuerangaben bleiben erhalten.'}
		>
			{#if opened}<input type="hidden" name="id" value={opened.id} />{/if}
			{#if refinancing}
				<input type="hidden" name="replacesLoanId" value={refinancing.id} />
				<p class="muted small form-wide">
					Löst das Darlehen bei <strong>{refinancing.bank}</strong> (Zinsbindung bis {formatDate(
						refinancing.fixedUntilDate
					)}) ab. Alle übernommenen Werte lassen sich anpassen.
				</p>
				{#if errors?.replacesLoanId}
					<p class="error form-wide">{errors.replacesLoanId}</p>
				{/if}
			{/if}
			<Field label="Bank" error={errors?.bank}
				><input
					name="bank"
					maxlength="120"
					required
					defaultValue={values?.bank ?? opened?.bank ?? refinancing?.bank ?? ''}
				/></Field
			>
			<Field label="Darlehenssumme (€)" error={errors?.principal}
				><input
					name="principal"
					inputmode="decimal"
					required
					defaultValue={values?.principal ??
						(opened
							? formatCentsPlain(opened.principal)
							: refinancing
								? formatCentsPlain(
										refinancing.atEnd && refinancing.atEnd > 0
											? refinancing.atEnd
											: refinancing.principal
									)
								: '')}
				/></Field
			>
			<Field label="Auszahlungsdatum" error={errors?.disbursementDate}
				><input
					name="disbursementDate"
					type="date"
					required
					defaultValue={values?.disbursementDate ??
						opened?.disbursementDate ??
						refinancing?.fixedUntilDate ??
						''}
				/></Field
			>
			<Field label="Sollzins pro Jahr (%)" error={errors?.annualRate}
				><input
					name="annualRate"
					inputmode="decimal"
					required
					defaultValue={values?.annualRate ??
						(opened ? String(opened.annualRate).replace('.', ',') : '')}
				/></Field
			>
			<Field label="Monatliche Rate (€)" error={errors?.payment}
				><input
					name="payment"
					inputmode="decimal"
					required
					defaultValue={values?.payment ?? (opened ? formatCentsPlain(opened.payment) : '')}
				/></Field
			>
			<Field label="Ende der Zinsbindung" error={errors?.fixedUntilDate}
				><input
					name="fixedUntilDate"
					type="date"
					required
					defaultValue={values?.fixedUntilDate ?? opened?.fixedUntilDate ?? ''}
				/></Field
			>
			<Field label="Anschlussfinanzierung prüfen (Monate vorher)" error={errors?.leadMonths}
				><input
					name="leadMonths"
					type="number"
					min="1"
					max="36"
					required
					defaultValue={values?.leadMonths ?? opened?.leadMonths ?? refinancing?.leadMonths ?? 6}
				/></Field
			>
			{#if !refinancing && predecessorOptions.length > 0}
				<Field
					label="Löst Darlehen ab (optional)"
					hint="Verknüpft dieses Darlehen als Anschlussfinanzierung mit einem bestehenden Darlehen."
					error={errors?.replacesLoanId}
				>
					<select
						name="replacesLoanId"
						value={values?.replacesLoanId ?? opened?.replacesLoanId ?? ''}
					>
						<option value="">Keines (eigenständiges Darlehen)</option>
						{#each predecessorOptions as candidate (candidate.id)}
							<option value={candidate.id}>
								{candidate.bank} · {formatDate(candidate.disbursementDate)} bis {formatDate(
									candidate.fixedUntilDate
								)}
							</option>
						{/each}
					</select>
				</Field>
			{/if}
			{#if !refinancing && !opened?.successorId}
				<Field
					label="Vorzeitig abgelöst am (optional)"
					hint="Nur ausfüllen, wenn das Darlehen ohne Anschlussfinanzierung vollständig zurückgezahlt wurde."
					error={errors?.settledDate}
				>
					<input
						name="settledDate"
						type="date"
						defaultValue={values?.settledDate ?? opened?.settledDate ?? ''}
					/>
				</Field>
			{/if}
		</FormDialog>
	{/key}
{/if}

<style>
	.summary-tiles {
		margin-bottom: 1.25rem;
	}
	.historical {
		color: var(--color-muted);
	}
	.loan-name {
		display: flex;
		align-items: flex-start;
		gap: 0.35rem;
	}
	.loan-name.followup {
		padding-left: 0.75rem;
	}
	.chain-arrow {
		color: var(--color-muted);
		flex: none;
	}
	.sub {
		display: block;
	}
</style>
