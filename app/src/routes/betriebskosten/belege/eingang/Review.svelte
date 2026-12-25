<script lang="ts">
	import Original from './Original.svelte';
	import {
		regionLabels,
		type Target,
		type Regions,
		type Region
	} from '#lib/domain/receipt-rules.ts';
	import { targets } from './text-layout';
	import { untrack } from 'svelte';
	import { enhance, deserialize } from '$app/forms';
	import { beforeNavigate } from '$app/navigation';
	import Alert from '#lib/components/Alert.svelte';
	import DocumentLink from '#lib/components/DocumentLink.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { formatDate } from '#lib/dates.ts';
	import {
		blankPosition,
		canonicalAmounts,
		MAX_POSITIONS,
		difference,
		type Position
	} from '#lib/domain/receipt-draft.ts';
	import { formatCents, formatCentsPlain, parseCents } from '#lib/money.ts';
	import type { PageData } from './$types';

	let {
		data,
		current,
		readOnly,
		locked,
		ondirty,
		error,
		onsubmit
	}: {
		data: PageData;
		current: NonNullable<PageData['current']>;
		readOnly: boolean;
		locked: boolean;
		ondirty: (value: boolean) => void;
		error?: string;
		onsubmit: () => void;
	} = $props();
	let fields = $state(untrack(() => structuredClone(current.fields)));
	let busy = $state(false);
	let confirm = $state(false);
	let applyRule = $state(false);
	let remember = $state(false);
	let regions = $state<Regions>(untrack(() => structuredClone(current.regions)));
	let focus = $state<Target>('total');
	let descriptionIndex = $state(0);
	const uncertain = $derived(
		targets.filter((key) => (current.facts.marks?.[key]?.confidence ?? 100) < 80)
	);
	function chooseValue(key: Target, value: string, region: Region) {
		if (key === 'total') {
			fields.total = value;
			if (!split) fields.positions[0].amount = value;
		} else if (key === 'start') fields.periodStart = value;
		else if (key === 'end') fields.periodEnd = value;
		else if (key === 'date') fields.invoiceDate = value;
		else if (key === 'description') fields.positions[descriptionIndex].description = value;
		else if (key === 'supplier' || key === 'number') fields[key] = value;
		else return;
		regions[key] = region;
		focus = key;
	}
	const disconnect = $derived(
		current.linked.some(
			(id) =>
				fields.propertyId !== current.fields.propertyId ||
				!fields.positions.some((p) => p.itemId === id)
		)
	);
	let payments = $state<string[]>([]);
	let checks = $state(untrack(() => current.checks));
	let checking = $state(false);
	let unavailable = $state(false);
	const url = $derived(`/dokumente/${current.id}/herunterladen?inline=1`);
	const split = $derived(fields.positions.length > 1);
	const keys = $derived(
		data.keys.filter((k) => !k.propertyId || k.propertyId === fields.propertyId)
	);
	const circles = $derived(data.circles.filter((c) => c.propertyId === fields.propertyId));
	const amounts = $derived(canonicalAmounts(fields, data.amountInput));
	const left = $derived(difference(amounts));
	const serialized = $derived(JSON.stringify(amounts));
	const dirty = $derived(
		JSON.stringify(fields) !== JSON.stringify(current.fields) ||
			JSON.stringify(regions) !== JSON.stringify(current.regions) ||
			remember
	);
	$effect(() => {
		ondirty(dirty || payments.length > 0 || applyRule);
		return () => ondirty(false);
	});
	const selected = $derived(
		checks.payments.filter((p) => payments.includes(p.id)).reduce((sum, p) => sum + p.amount, 0)
	);
	const category = (id: string) => data.categories.find((c) => c.id === id);
	const ruleAllowed = $derived(
		current.eligible &&
			fields.number === current.facts.number &&
			fields.supplier === current.facts.supplier &&
			fields.invoiceDate === current.facts.date &&
			fields.periodStart === current.facts.start &&
			fields.periodEnd === current.facts.end &&
			fields.positions[0].description === current.facts.description &&
			parseCents(amounts.total) === parseCents(current.facts.total) &&
			fields.propertyId === current.fields.propertyId &&
			!split &&
			!checks.warnings.length &&
			!checks.duplicate &&
			!category(fields.positions[0].categoryId)?.consumptionBased &&
			!keys.some((k) => k.id === fields.positions[0].allocationKeyId && k.kind === 'direct')
	);
	function setDefaults(p: Position) {
		const c = category(p.categoryId);
		p.allocable = !!c?.allocable;
		p.allocationKeyId = keys.find((k) => k.id === c?.allocationKeyId)?.id ?? '';
		p.billingCircleId = circles.find((r) => r.id === c?.billingCircleId)?.id ?? '';
	}
	function addPosition() {
		if (!split) fields.positions[0].amount = fields.total;
		const diff = difference(amounts);
		fields.positions.push({ ...blankPosition(), amount: diff ? formatCentsPlain(diff) : '' });
	}
	beforeNavigate(({ cancel }) => {
		if (dirty && !busy && !window.confirm('Ungespeicherte Änderungen verwerfen?')) cancel();
	});
	// Recheck the edited supplier, property, period and sum without saving or creating a payment.
	const reviewKey = $derived(
		JSON.stringify([
			fields.supplier,
			fields.number,
			fields.invoiceDate,
			fields.periodStart,
			fields.periodEnd,
			fields.propertyId,
			fields.total,
			fields.positions.length,
			fields.positions[0].description,
			fields.positions[0].categoryId
		])
	);
	let lastKey = untrack(() => reviewKey);
	$effect(() => {
		const key = reviewKey;
		if (lastKey === key) return;
		lastKey = key;
		payments = [];
		confirm = false;
		applyRule = false;
		checking = true;
		unavailable = false;
		const abort = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const body = new FormData();
				body.set('fields', serialized);
				body.set('id', current.id);
				if (current.editing) body.set('editing', '1');
				const result = deserialize(
					await (
						await fetch('?/check', {
							method: 'POST',
							body,
							signal: abort.signal,
							headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
						})
					).text()
				);
				if (result.type === 'success' && result.data && !abort.signal.aborted)
					checks = result.data as typeof checks;
				else if (!abort.signal.aborted) unavailable = true;
			} catch {
				if (!abort.signal.aborted) unavailable = true;
			} finally {
				if (!abort.signal.aborted) checking = false;
			}
		}, 350);
		return () => {
			clearTimeout(timer);
			abort.abort();
		};
	});
</script>

<div class="review">
	<section class="preview" aria-label="Original">
		<div class="top">
			<DocumentLink document={current} /><span class="source">{current.facts.source}</span>
		</div>
		{#if current.mimeType === 'application/pdf' || current.mimeType.startsWith('image/')}
			<Original
				{url}
				pdf={current.mimeType === 'application/pdf'}
				bind:focus
				descriptionPosition={split ? descriptionIndex + 1 : undefined}
				marks={current.facts.marks ?? {}}
				{regions}
				templates={data.templates}
				readOnly={readOnly || busy || locked}
				onchoose={chooseValue}
			/>
		{:else}
			<div class="paper">
				<div class="muted">
					{current.facts.source === 'Manuell'
						? 'Gespeicherte Angaben'
						: 'Elektronische Rechnung · ' + current.facts.source}
				</div>
				<h3>{current.facts.supplier || 'Aussteller fehlt'}</h3>
				<div>Nr. {current.facts.number || '–'}</div>
				<div>{current.facts.date ? formatDate(current.facts.date) : 'Datum fehlt'}</div>
				<hr />
				<strong>{current.facts.description || 'Leistung fehlt'}</strong>
				<p>{current.facts.address}</p>
				{#if current.facts.start && current.facts.end}<p>
						{formatDate(current.facts.start)} – {formatDate(current.facts.end)}
					</p>{/if}
				<hr />
				<div class="total">
					Brutto <strong>{current.facts.total ? current.facts.total + ' €' : '–'}</strong>
				</div>
			</div>
		{/if}
		{#if current.facts.evidence.length}
			<details>
				<summary>Erkannte Angaben ({current.facts.evidence.length})</summary>
				{#each current.facts.evidence as text, i (i)}<div class="evidence">{text}</div>{/each}
			</details>
		{/if}
	</section>
	<form
		method="POST"
		action="?/review"
		use:enhance={({ cancel, formData }) => {
			if (busy || readOnly || locked) {
				cancel();
				return;
			}
			if (
				formData.get('decision') === 'undo' &&
				!window.confirm(
					'Alle Positionen zurück in den Eingang legen? Zugeordnete Zahlungen bleiben als Ausgaben erhalten und werden gelöst. Eine Folgeregel dieser Rechnung endet.'
				)
			) {
				cancel();
				return;
			}
			if (
				formData.get('decision') === 'dismiss' &&
				!window.confirm('Entwurf verwerfen und das Original unter Dokumente behalten?')
			) {
				cancel();
				return;
			}
			busy = true;
			onsubmit();
			return async ({ update, result }) => {
				try {
					await update({ reset: false, navigate: false, refreshAll: result.type === 'success' });
				} finally {
					busy = false;
				}
			};
		}}
	>
		<input type="hidden" name="id" value={current.id} />
		<input type="hidden" name="revision" value={current.revision} />
		<input type="hidden" name="fields" value={serialized} />
		<input type="hidden" name="regions" value={JSON.stringify(regions)} />
		<fieldset disabled={readOnly || busy || locked}>
			<legend>{current.editing ? 'Rechnung korrigieren' : 'Rechnung prüfen'}</legend>
			{#if current.editing}
				<p class="muted">
					Alle Positionen teilen sich dieses Original. Freigegebene Abrechnungen bleiben
					unverändert. {current.hasRule
						? 'Speichern beendet die aktive Folgeregel dieser Rechnung.'
						: ''}
				</p>
				{#if disconnect}
					<label class="inline"
						><input name="unlink" type="checkbox" required /> Verknüpfungen der entfernten oder verschobenen
						Positionen lösen. Die Zahlungen bleiben als Ausgaben erhalten.</label
					>
				{/if}
			{/if}
			{#if uncertain.length}<p class="note">
					Unsicher gelesen · {uncertain.map((k) => regionLabels[k]).join(', ')}. Bitte mit dem
					Original vergleichen.
				</p>{/if}
			{#each current.facts.warnings as warning, i (i)}<p class="note">{warning}</p>{/each}
			<div class="grid">
				<label class="wide"
					>Lieferant<input
						maxlength="200"
						onfocus={() => (focus = 'supplier')}
						bind:value={fields.supplier}
					/></label
				>
				<label
					>Rechnungsnummer<input
						maxlength="100"
						onfocus={() => (focus = 'number')}
						bind:value={fields.number}
					/></label
				>
				<label
					>Rechnungsdatum<input
						type="date"
						required
						onfocus={() => (focus = 'date')}
						bind:value={fields.invoiceDate}
					/></label
				>
				<label
					>Leistung von<input
						type="date"
						required
						onfocus={() => (focus = 'start')}
						bind:value={fields.periodStart}
					/></label
				>
				<label
					>Leistung bis<input
						type="date"
						required
						onfocus={() => (focus = 'end')}
						bind:value={fields.periodEnd}
					/></label
				>
				<label
					>Objekt<select
						required
						bind:value={fields.propertyId}
						onchange={(e) => {
							fields.propertyId = e.currentTarget.value;
							fields.positions.forEach(setDefaults);
						}}
					>
						<option value="">Bitte wählen</option>
						{#each data.properties as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
					</select></label
				>
				<label class="amount"
					>Bruttobetrag in €<input
						inputmode="decimal"
						required
						onfocus={() => (focus = 'total')}
						bind:value={fields.total}
						oninput={(e) => {
							if (!split) fields.positions[0].amount = e.currentTarget.value;
						}}
					/></label
				>
			</div>
			{#if data.amountInput === 'datev'}<p class="muted">
					DATEV-Eingabe · Ohne Komma sind die letzten zwei Stellen Cent. Gesamtbetrag {amounts.total}
					€
				</p>{/if}
			{#if !dirty && current.hints.length}<p class="muted">{current.hints.join(' ')}</p>{/if}
			{#each fields.positions as pos, index (pos)}
				<div class="position">
					{#if split}<div class="total">
							<strong>Position {index + 1}</strong><button
								type="button"
								class="secondary small"
								onclick={() => {
									fields.positions.splice(index, 1);
									if (descriptionIndex >= index)
										descriptionIndex = Math.max(0, descriptionIndex - 1);
									if (fields.positions.length === 1) fields.positions[0].amount = fields.total;
								}}>Entfernen</button
							>
						</div>{/if}
					<div class="grid">
						<label class:wide={!split}
							>Beschreibung<input
								required
								maxlength="200"
								onfocus={() => {
									descriptionIndex = index;
									focus = 'description';
								}}
								bind:value={pos.description}
							/></label
						>
						{#if split}<label
								>Betrag in €<input required inputmode="decimal" bind:value={pos.amount} /></label
							>{/if}
						<label
							>Kostenart<select
								required
								bind:value={pos.categoryId}
								onchange={(e) => {
									pos.categoryId = e.currentTarget.value;
									setDefaults(pos);
								}}
							>
								<option value="">Bitte wählen</option>
								{#each data.categories as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
							</select></label
						>
						<label
							>Umlageschlüssel<select required bind:value={pos.allocationKeyId}>
								<option value="">Bitte wählen</option>
								{#each keys as key (key.id)}<option value={key.id}>{key.name}</option>{/each}
							</select></label
						>
						{#if circles.length}
							<label class="wide"
								>Abrechnungskreis<select bind:value={pos.billingCircleId}>
									<option value="">Alle Einheiten</option>
									{#each circles as circle (circle.id)}<option value={circle.id}
											>{circle.name}</option
										>{/each}
								</select></label
							>
						{/if}
					</div>
					<label class="inline"
						><input
							type="checkbox"
							disabled={!category(pos.categoryId)?.allocable}
							bind:checked={pos.allocable}
						/> Auf Mieter umlegen</label
					>
					{#if category(pos.categoryId)?.consumptionBased}<p class="note">
							Bitte ergänze Verbrauch und CO₂-Daten nach der Übernahme am Beleg.
						</p>{/if}
				</div>
			{/each}
			{#if fields.positions.length < MAX_POSITIONS}
				<button class="secondary small" type="button" onclick={addPosition}
					><Icon name="plus" size={14} />{split
						? 'Position hinzufügen'
						: 'Betrag aufteilen'}</button
				>
			{/if}
			{#if split}
				<p class:negative={left !== 0}>
					{left === undefined
						? 'Bitte ergänze die Beträge.'
						: left === 0
							? 'Positionen stimmen mit der Rechnung überein.'
							: `Differenz zur Rechnung · ${formatCents(left)}`}
				</p>
				<p class="muted">
					Alle Positionen teilen das Original. Zahlungen lassen sich später je Beleg zuordnen.
				</p>
			{/if}
			<div class="checks" aria-live="polite">
				{#if checking}
					<span class="muted">Prüfe Dubletten und Zahlungen …</span>
				{:else if unavailable}
					<p class="negative">Prüfung fehlgeschlagen. Bitte speichere den Entwurf erneut.</p>
				{:else if checks.duplicate}
					<Alert tone="danger"
						>Diese Rechnungsnummer gibt es bei diesem Lieferanten bereits.
						{#if checks.duplicate.item}<a href="/betriebskosten/belege/{checks.duplicate.item}"
								>Zum Beleg</a
							>{:else}{checks.duplicate.name}{/if}
					</Alert>
				{:else}
					{#if checks.warnings.length}
						<Alert tone="warning">
							{#each checks.warnings as warning (warning)}<p>{warning}</p>{/each}
							{#if checks.similarId}<a href="/betriebskosten/belege/{checks.similarId}"
									>Beleg vergleichen</a
								>{/if}
							<label class="inline"
								><input type="checkbox" name="confirm" required bind:checked={confirm} /> Geprüft, eigenständige
								Rechnung</label
							>
						</Alert>
					{/if}
					{#if checks.payments.length && !split && !current.editing}
						<strong>Passende Zahlungen</strong>
						{#each checks.payments as payment (payment.id)}
							<label class="inline"
								><input
									type="checkbox"
									name="payment"
									bind:group={payments}
									value={payment.id}
								/>{formatDate(payment.date)} · {payment.description} · {formatCents(
									payment.amount
								)}{payment.fromBank ? ' · Bank' : ''}</label
							>
						{/each}
						{#if payments.length}<p>
								Noch offen · {formatCents((parseCents(amounts.total) ?? 0) - selected)}
							</p>{/if}
						<p class="muted">
							Ausgewählte Ausgaben werden verknüpft. Es entsteht keine neue Zahlung.
						</p>
					{/if}
					{#if !split && fields.supplier.trim() && !readOnly}
						<label class="inline"
							><input type="checkbox" name="remember" bind:checked={remember} /> Zuordnung für künftige
							Rechnungen merken</label
						>
						{#if remember}<p class="muted">
								Für denselben Lieferanten, dasselbe Objekt und dieselbe Beschreibung. Eine passende
								Zuordnungsregel wird aktualisiert.
								{#if (current.mimeType.startsWith('image/') || current.mimeType === 'application/pdf') && current.facts.supplier && (fields.supplier !== current.facts.supplier || fields.positions[0].description !== current.facts.description)}Bei
									gleicher Schreibweise schlägt mietkartei deine Korrektur vor.{/if}
								{Object.keys(regions).length ? 'Markierungen werden als Vorlage gespeichert.' : ''} Frühere
								Belege kannst du anschließend einzeln auswählen.
							</p>{/if}
					{/if}
					{#if ruleAllowed}
						<label class="inline"
							><input type="checkbox" name="rule" bind:checked={applyRule} /> Folgerechnungen automatisch
							übernehmen</label
						>
						<p class="muted">
							Nur XML mit identischem Lieferanten, Empfänger, Leistungsort, Leistung, Betrag und
							direkt anschließendem Zeitraum. Zahlungen bleiben zur Prüfung offen.
						</p>
					{/if}
				{/if}
			</div>
			{#if error}<Alert tone="danger">{error}</Alert>{/if}
			{#if !readOnly}
				<div class="actions">
					{#if current.editing}
						<button
							name="decision"
							value="correct"
							disabled={checking || unavailable || !!checks.duplicate || (split && left !== 0)}
							>Änderungen speichern</button
						>
						{#if current.automatic}<button
								class="secondary"
								name="decision"
								value="undo"
								formnovalidate>Übernahme rückgängig machen</button
							>{/if}
						<a href="/betriebskosten/belege/{current.fields.positions[0].itemId}"
							>Zurück zum Beleg</a
						>
					{:else}
						<button class="secondary" name="decision" value="save" formnovalidate
							>Entwurf speichern</button
						>
						<button
							name="decision"
							value="accept"
							disabled={checking || unavailable || !!checks.duplicate || (split && left !== 0)}
							><Icon name="check" size={16} />
							{split ? 'Positionen übernehmen' : 'Beleg übernehmen'}</button
						>

						<button class="secondary small" name="decision" value="dismiss" formnovalidate
							>Nur ablegen</button
						>{/if}
				</div>
			{/if}
		</fieldset>
	</form>
</div>

<style>
	.review {
		display: grid;
		grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
		align-items: start;
		gap: 2rem;
		margin-top: 1.6rem;
	}
	.preview {
		border-radius: var(--radius);
		background: var(--color-subtle);
		border: 1px solid var(--color-border);
		padding: 1rem;
		overflow-wrap: anywhere;
		position: sticky;
		top: 1rem;
		max-height: calc(100vh - 2rem);
		overflow: auto;
	}
	.top,
	.total {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	.top {
		font-size: var(--text-sm);
		margin-bottom: 1rem;
	}
	.source {
		font-size: var(--text-xs);
		background: var(--color-hover);
		border-radius: 6px;
		padding: 0.18rem 0.6rem;
	}
	.paper {
		padding: clamp(1rem, 3vw, 2.4rem);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: 5px;
		line-height: 1.65;
		box-shadow: var(--shadow);
	}
	.paper h3 {
		margin: 1rem 0 0.45rem;
		font-size: var(--text-xl);
	}
	hr {
		border: 0;
		border-bottom: 1px solid var(--color-border);
		margin: 2rem 0;
	}
	.paper .total {
		font-size: var(--text-lg);
	}
	details {
		margin-top: 1rem;
		font-size: var(--text-sm);
	}
	summary {
		cursor: pointer;
	}
	.evidence {
		padding: 0.5rem 0;
		border-bottom: 1px solid var(--color-border);
	}
	form,
	fieldset,
	label,
	input:not([type='checkbox']),
	select {
		min-width: 0;
		max-width: 100%;
	}
	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		display: block;
	}
	legend {
		padding: 0;
		font-size: var(--text-lg);
		font-weight: 620;
		margin-bottom: 0.85rem;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.9rem;
	}
	.wide {
		grid-column: 1/-1;
	}
	.muted,
	.note {
		font-size: var(--text-sm);
		margin: 0.6rem 0;
	}
	.note {
		border-left: 3px solid var(--color-muted);
		padding: 0.3rem 0.8rem;
	}
	.amount input {
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.position,
	.checks {
		border-top: 1px solid var(--color-border);
		padding: 1rem 0;
		margin-top: 1rem;
	}
	.position .total {
		margin-bottom: 0.8rem;
	}
	.inline {
		margin-top: 0.7rem;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.negative {
		color: var(--color-danger);
	}
	.actions button[value='accept'] {
		order: -1;
	}
	.actions {
		display: flex;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	@media (max-width: 980px) {
		.review {
			grid-template-columns: minmax(0, 1fr);
			gap: 1.5rem;
		}
		.preview {
			position: static;
			max-height: none;
		}
		.paper {
			padding: 1rem;
		}
		.paper hr {
			margin: 0.75rem 0;
		}
	}
	@media (max-width: 420px) {
		.grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.actions button {
			width: 100%;
		}
	}
</style>
