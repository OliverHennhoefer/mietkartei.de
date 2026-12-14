<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import Badge from '#lib/components/Badge.svelte';
	import FormDialog from '#lib/components/FormDialog.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import Field from '#lib/components/Field.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import {
		matchingFieldIds,
		matchingFieldLabels,
		ruleDirectionIds,
		ruleDirectionLabels
	} from '#lib/domain/bank-matching.ts';
	import { bySeverity, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// ?neu opens the create dialog; it stays open while the server refuses the input.
	const creating = $derived(page.url.searchParams.has('neu') && !(form && 'created' in form));
	// Whether the dialog created a row, noted above the list once it has closed.
	let created = $state(false);
	$effect(() => {
		if (creating) created = false;
	});
	const createdShown = $derived(!creating && (created || Boolean(form && 'created' in form)));

	// A refused edit belongs to the edit dialog, everything else to the create dialog.
	const editRefused = $derived(form && 'edit' in form ? form : undefined);
	const errors = $derived(form && 'errors' in form && !editRefused ? form.errors : undefined);
	const values = $derived(form && 'values' in form && !editRefused ? form.values : undefined);
	const editValues = $derived(
		editRefused?.values ??
			(data.editing && {
				name: data.editing.name ?? '',
				target: data.editing.leaseId
					? `lease:${data.editing.leaseId}`
					: `contra:${data.editing.contraAccountId}`,
				field: data.editing.field,
				pattern: data.editing.pattern,
				direction: data.editing.direction,
				confirmed: data.editing.confirmed ? 'on' : ''
			})
	);
	const leaseLabels = $derived(new Map(data.leases.map((lease) => [lease.id, lease.label])));
	type Rule = PageProps['data']['rules'][number];

	/** Where the rule books: „Miete · EG links – Müller“ or „Gegenkonto 4403 Wasser/Müll“. */
	function targetLabel(rule: Rule): string {
		if (rule.leaseId) {
			return `Miete · ${leaseLabels.get(rule.leaseId) ?? 'Unbekannter Mietvertrag'}`;
		}
		const contra = rule.contraAccountId ? data.contraLabels[rule.contraAccountId] : undefined;
		return `Gegenkonto ${contra ?? 'unbekannt'}`;
	}

	/** Rules from before names show where they book instead. */
	const nameOf = (rule: Rule) => rule.name || targetLabel(rule);

	const sort = new TableSort<Rule>({
		name: byText(nameOf),
		lease: byText(targetLabel),
		field: byText((rule) => matchingFieldLabels[rule.field]),
		pattern: byText((rule) => rule.pattern),
		direction: byText((rule) => ruleDirectionLabels[rule.direction]),
		status: bySeverity((rule) => (rule.confirmed ? 0 : 1))
	});
</script>

<!-- The heading and the tab bar come from +layout.svelte; this page is the "Regeln" tab. -->
<h2 class="visually-hidden">Zuordnungsregeln</h2>
{#if createdShown}<p role="status">Die Regel wurde angelegt.</p>{/if}
<p class="muted">
	Regeln gelten in der Reihenfolge, in der sie angelegt wurden; die erste passende gewinnt.
	Bestätigte Regeln buchen Umsätze beim Import automatisch, unbestätigte machen nur einen Vorschlag.
	Eine Regel auf einen Mietvertrag bucht nur eingehende Umsätze. Eine Regel auf ein Gegenkonto (etwa
	„4403 Stadtwerke“) gilt für die Richtung, die du wählst: Bekommt ein Mieter auch Geld von dir,
	etwa für die Hausordnung, bucht eine Regel für „nur Ausgänge“ diese Zahlungen, ohne seine Miete zu
	berühren.
</p>
<p class="muted">
	Wenn du einen Umsatz als Miete einem Mietvertrag zuordnest oder auf ein Gegenkonto buchst, merkt
	sich Mietkartei die IBAN (ohne IBAN den Namen) als bestätigte Regel für diese Richtung. Buchst du
	einen Umsatz, zu dem eine Regel passt, woandershin, wird die Regel wieder zum Vorschlag – so
	landet Geld von einem Zahler für mehrere Mietverträge (etwa dem Jobcenter) nicht automatisch beim
	falschen.
</p>

{#if data.rules.length === 0}
	<EmptyState
		title="Noch keine Zuordnungsregeln"
		text="Lege eine Regel an, ordne einen Umsatz als Miete zu oder buche ihn auf ein Gegenkonto; die Zuordnung wird dann gemerkt."
	/>
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Zuordnungsregeln">
			<thead>
				<tr>
					<SortHeader {sort} key="name">Name</SortHeader>
					<SortHeader {sort} key="lease">Bucht auf</SortHeader>
					<SortHeader {sort} key="field">Feld</SortHeader>
					<SortHeader {sort} key="pattern">Enthält</SortHeader>
					<SortHeader {sort} key="direction">Richtung</SortHeader>
					<SortHeader {sort} key="status">Status</SortHeader>
					<th class="actions"><span class="visually-hidden">Aktionen</span></th>
				</tr>
			</thead>
			<tbody>
				{#each sort.rows(data.rules) as rule (rule.id)}
					<tr>
						<td>
							<a href="?bearbeiten={rule.id}" data-sveltekit-reset="false">{nameOf(rule)}</a>
						</td>
						<td>{targetLabel(rule)}</td>
						<td>{matchingFieldLabels[rule.field]}</td>
						<td>{rule.pattern}</td>
						<td>{ruleDirectionLabels[rule.direction]}</td>
						<td>
							{#if rule.confirmed}
								<Badge tone="success">bestätigt</Badge>
							{:else}
								<Badge tone="warning">Vorschlag</Badge>
							{/if}
						</td>
						<td class="actions">
							{#if !rule.confirmed}
								<form method="POST" action="?/confirm" class="inline" use:enhance>
									<input type="hidden" name="id" value={rule.id} />
									<button type="submit" class="secondary small">Bestätigen</button>
								</form>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if creating}
	{#if data.leases.length === 0 && data.contraAccounts.length === 0}
		<FormDialog title="Regel anlegen" close="/bank/regeln">
			<p class="form-wide">
				Eine Regel ordnet einem Mietvertrag oder einem Gegenkonto zu. Lege zuerst einen
				<a href="/vertraege/neu">Mietvertrag</a> an.
			</p>
		</FormDialog>
	{:else}
		<FormDialog
			title="Regel anlegen"
			action="?/create"
			submitLabel="Regel anlegen"
			close="/bank/regeln"
			onsaved={() => (created = true)}
		>
			{@render ruleFields(values, errors)}
		</FormDialog>
	{/if}
{/if}

{#snippet ruleFields(
	values: Record<string, string> | undefined,
	errors: Partial<Record<string, string>> | undefined
)}
	<Field label="Name" error={errors?.name} hint="Woran du die Regel erkennst.">
		<input
			name="name"
			maxlength="100"
			defaultValue={values?.name ?? ''}
			placeholder="z. B. Miete Müller oder Stadtwerke"
			aria-invalid={errors?.name ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Bucht auf" error={errors?.target}>
		<select name="target" aria-invalid={errors?.target ? 'true' : undefined} required>
			{#if data.leases.length}
				<optgroup label="Miete an Mietvertrag">
					{#each data.leases as lease (lease.id)}
						<option value="lease:{lease.id}" selected={values?.target === `lease:${lease.id}`}>
							{lease.label}
						</option>
					{/each}
				</optgroup>
			{/if}
			{#if data.contraAccounts.length}
				<optgroup label="Gegenkonto">
					{#each data.contraAccounts as account (account.id)}
						<option
							value="contra:{account.id}"
							selected={values?.target === `contra:${account.id}`}
						>
							{account.label}
						</option>
					{/each}
				</optgroup>
			{/if}
		</select>
	</Field>
	<Field label="Feld" error={errors?.field}>
		<select name="field" aria-invalid={errors?.field ? 'true' : undefined} required>
			{#each matchingFieldIds as field (field)}
				<option value={field} selected={(values?.field ?? 'counterpartIban') === field}>
					{matchingFieldLabels[field]}
				</option>
			{/each}
		</select>
	</Field>
	<Field label="Enthält" error={errors?.pattern} hint="Groß- und Kleinschreibung ist egal.">
		<input
			name="pattern"
			defaultValue={values?.pattern ?? ''}
			placeholder="z. B. DE12 5001 0517 5407 3249 31 oder Müller"
			aria-invalid={errors?.pattern ? 'true' : undefined}
			required
		/>
	</Field>
	<Field
		label="Richtung"
		error={errors?.direction}
		hint="Eine Regel auf einen Mietvertrag gilt immer nur für Eingänge."
	>
		<select name="direction" aria-invalid={errors?.direction ? 'true' : undefined}>
			{#each ruleDirectionIds as direction (direction)}
				<option value={direction} selected={(values?.direction ?? 'both') === direction}>
					{ruleDirectionLabels[direction]}
				</option>
			{/each}
		</select>
	</Field>
	<label class="inline form-wide">
		<input type="checkbox" name="confirmed" checked={values ? values.confirmed === 'on' : true} />
		Bestätigt: beim Import automatisch zuordnen
	</label>
{/snippet}

{#if data.editing && editValues}
	{#key data.editing.id}
		<FormDialog
			title="Regel bearbeiten"
			action="?/update"
			deleteAction="?/delete"
			deleteMessage="Regel „{data.editing.name ||
				`${matchingFieldLabels[data.editing.field]} enthält ${data.editing.pattern}`}“ löschen?"
			close="/bank/regeln"
		>
			<input type="hidden" name="id" value={data.editing.id} />
			{@render ruleFields(editValues, editRefused?.errors)}
		</FormDialog>
	{/key}
{/if}

<style>
	.inline {
		display: inline;
		margin-right: 0.5rem;
	}
</style>
