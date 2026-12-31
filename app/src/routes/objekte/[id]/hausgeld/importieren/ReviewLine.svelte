<script lang="ts">
	import AssociationKeyFields from '#lib/components/AssociationKeyFields.svelte';
	import Field from '#lib/components/Field.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import type { AssociationKeyVersion } from '#lib/domain/association-keys.ts';
	import { lineLabels, type SourceLine } from '#lib/domain/association-import.ts';
	import { taxReliefLabels } from '#lib/labels.ts';
	import { formatCents, formatCentsPlain } from '#lib/money.ts';
	import { categoryFields, clearPreviousAgreement, type ReviewLine } from './review';
	import type { PageData } from './$types';

	let {
		row = $bindable(),
		index,
		options,
		associationKeys,
		matches,
		duplicate,
		changed,
		show
	}: {
		row: ReviewLine;
		index: number;
		options: PageData['options'];
		associationKeys: Map<string, AssociationKeyVersion>;
		matches: PageData['review']['existing'];
		duplicate?: string;
		changed: () => void;
		show: (source: SourceLine) => void;
	} = $props();
	const ignored = $derived(row.kind === 'ignore');
	const activeExistingId = $derived(
		matches.some((match) => match.id === row.existingId) ? row.existingId : ''
	);
</script>

{#snippet categorySelect()}
	<Field label="Kostenart">
		<select
			name="{index}.categoryId"
			value={row.categoryId}
			required
			onchange={(event) => {
				row.existingId = '';
				clearPreviousAgreement(row);
				Object.assign(row, categoryFields(options, event.currentTarget.value));
			}}
		>
			<option value="">Bitte wählen</option>
			{#each options.categories as category (category.id)}<option value={category.id}
					>{category.name}</option
				>{/each}
		</select>
	</Field>
{/snippet}

<fieldset id="position-{index}" class:ignored>
	<legend class="visually-hidden">Position {index + 1}</legend>
	<input type="hidden" name="{index}.page" value={row.source?.page ?? ''} />
	<div class="line">
		<label
			>Position {index + 1}
			<input
				name="{index}.description"
				bind:value={row.description}
				oninput={() => clearPreviousAgreement(row)}
				maxlength="200"
				required={!ignored}
			/>
		</label>
		<label
			>Dein Anteil in €
			<input
				name="{index}.amount"
				inputmode="decimal"
				bind:value={row.amount}
				required={!ignored}
			/>
		</label>
		<label
			>Zuordnung
			<select
				name="{index}.kind"
				bind:value={row.kind}
				onchange={() => {
					clearPreviousAgreement(row);
					row.createItem = false;
					row.existingId = '';
				}}
			>
				{#each Object.entries(lineLabels) as [kind, label] (kind)}
					<option value={kind}>{label}</option>
				{/each}
			</select>
		</label>
		{#if row.source}
			{@const source = row.source}
			<button
				class="secondary small"
				type="button"
				onclick={() => show(source)}
				aria-label="Position {index + 1} auf Seite {source.page} prüfen"
			>
				<Icon name="eye" size={15} /> Seite {source.page}
			</button>
		{/if}
	</div>
	{#if row.hint}<p class="muted small">{row.hint}</p>{/if}
	{#if row.kind === 'allocableCosts'}
		{#if matches.length}
			<Field
				label="Passenden Heizkostenbeleg zuordnen"
				note="Prüfe die Messdienstabrechnung. Es entsteht kein weiterer Beleg."
			>
				<select
					name="{index}.existingId"
					value={activeExistingId}
					onchange={(event) => {
						row.existingId = event.currentTarget.value;
						if (row.existingId) row.createItem = false;
					}}
				>
					<option value="">Offen lassen</option>
					{#each matches as match (match.id)}
						<option value={match.id}>{match.description} · {formatCents(match.amount)}</option>
					{/each}
				</select>
			</Field>
			{#if !activeExistingId}
				<label class="inline">
					<input
						type="checkbox"
						name="{index}.createItem"
						bind:checked={row.createItem}
						onchange={() => {
							if (row.createItem) row.existingId = '';
						}}
					/>
					Trotzdem neuen Beleg anlegen
				</label>
			{/if}
		{:else}
			<label class="inline">
				<input
					type="checkbox"
					name="{index}.createItem"
					bind:checked={row.createItem}
					onchange={() => {
						if (row.createItem) row.existingId = '';
					}}
				/>
				Beleg anlegen
			</label>
		{/if}
		{#if duplicate}<p class="error">
				Mögliche Dublette · „{duplicate}“ ist bereits erfasst oder ausgewählt.
			</p>{/if}
		{#if row.createItem && !activeExistingId}
			<div class="form">
				{@render categorySelect()}
				<Field label="Umlageschlüssel für die Mieter">
					<select name="{index}.allocationKeyId" bind:value={row.allocationKeyId} required>
						<option value="">Bitte wählen</option>
						{#each options.keys as key (key.id)}<option value={key.id}>{key.name}</option>{/each}
					</select>
				</Field>
				{#if options.circles.length}
					<Field label="Abrechnungskreis">
						<select
							name="{index}.billingCircleId"
							bind:value={row.billingCircleId}
							onchange={() => clearPreviousAgreement(row)}
						>
							<option value="">Alle Einheiten</option>
							{#each options.circles as circle (circle.id)}<option value={circle.id}
									>{circle.name}</option
								>{/each}
						</select>
					</Field>
				{/if}

				<AssociationKeyFields
					bind:fields={row}
					choices={associationKeys}
					amount={row.amount}
					prefix="{index}."
					{changed}
				/>
				<Field label="Steuerermäßigung nach § 35a EStG">
					<select name="{index}.taxRelief" bind:value={row.taxRelief}>
						<option value="">Keine</option>
						{#each Object.entries(taxReliefLabels) as [key, label] (key)}<option value={key}
								>{label}</option
							>{/each}
					</select>
				</Field>
				{#if row.taxRelief}
					<Field
						label="Arbeitskosten in € (optional)"
						hint="Nur die für deine Wohnung ausgewiesenen Arbeitskosten ohne Material eintragen."
					>
						<input name="{index}.laborCost" inputmode="decimal" bind:value={row.laborCost} />
					</Field>
					{#if row.labor}
						{@const labor = row.labor}
						<div class="form-wide">
							<button type="button" class="secondary small" onclick={() => show(labor.source)}
								>Arbeitskosten auf Seite {labor.source.page} prüfen</button
							>
							<button
								type="button"
								class="secondary small"
								onclick={() => {
									row.laborCost = formatCentsPlain(labor.amount);
									changed();
								}}>{formatCents(labor.amount)} als Arbeitskosten einsetzen</button
							>
						</div>
					{/if}
				{/if}
			</div>
		{/if}
	{/if}
</fieldset>

<style>
	fieldset {
		min-width: 0;
		margin: 0;
		padding: 1.25rem 0;
		border: 0;
		border-bottom: 1px solid var(--color-border);
	}
	fieldset:first-of-type {
		padding-top: 0;
	}
	.line {
		display: grid;
		grid-template-columns: minmax(0, 1.3fr) minmax(8rem, 0.65fr) minmax(0, 1.25fr) 6.5rem;
		align-items: end;
		gap: 0.75rem;
	}
	.line label {
		min-width: 0;
	}
	.line button {
		min-height: 2.75rem;
	}
	.ignored .line {
		color: var(--color-muted);
	}
	.inline,
	p {
		margin: 0.65rem 0 0;
	}
	.form {
		padding: 1rem;
		margin-top: 1rem;
		background: var(--color-subtle);
		border-radius: var(--radius);
	}
	@container (max-width:45rem) {
		.line {
			grid-template-columns: minmax(0, 1fr) 8rem;
		}
	}
	@container (max-width:29rem) {
		.line {
			grid-template-columns: minmax(0, 1fr);
		}
		.line button {
			justify-self: start;
		}
	}
</style>
