<script lang="ts">
	import { untrack } from 'svelte';
	import { deserialize, enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Field from '#lib/components/Field.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import {
		applyCategorySelection,
		applyPropertySelection,
		type Fields
	} from '#lib/domain/receipt-draft.ts';
	import type { PageData } from './$types';

	let {
		current,
		properties,
		categories,
		keys,
		circles
	}: {
		current: NonNullable<PageData['current']>;
		properties: PageData['properties'];
		categories: PageData['categories'];
		keys: PageData['keys'];
		circles: PageData['circles'];
	} = $props();

	let fields = $state<Fields>(untrack(() => ({ ...current.fields })));
	let checks = $state(untrack(() => current.checks));
	let selectedPayments = $state<string[]>([]);
	const input = $derived(JSON.stringify(fields));
	let checkedInput = $state(untrack(() => JSON.stringify(current.fields)));
	let failedInput = $state('');
	const checking = $derived(input !== checkedInput);
	let saving = $state(false);
	let message = $state('');
	let errorText = $state('');
	let existingLink = $state<string | undefined>();

	const propertyKeys = $derived(
		keys.filter((k) => !k.propertyId || k.propertyId === fields.propertyId)
	);
	const propertyCircles = $derived(circles.filter((c) => c.propertyId === fields.propertyId));
	const missingCircle = $derived(
		!!fields.billingCircleId && !propertyCircles.some((c) => c.id === fields.billingCircleId)
	);
	const isXml = $derived(['text/xml', 'application/xml'].includes(current.mimeType));
	const isImage = $derived(current.mimeType.startsWith('image/'));
	const fileUrl = $derived(`/dokumente/${current.id}/herunterladen?inline=1`);

	async function refreshChecks(values: string, signal: AbortSignal) {
		try {
			const form = new FormData();
			form.set('id', current.id);
			form.set('fields', values);
			const response = await fetch('?/check', { method: 'POST', body: form, signal });
			const result = deserialize(await response.text());
			if (signal.aborted) return;
			if (result.type !== 'success' || !result.data) {
				failedInput = values;
				return;
			}
			checks = result.data as typeof checks;
			selectedPayments = selectedPayments.filter((id) => checks.payments.some((p) => p.id === id));
			checkedInput = values;
			failedInput = '';
		} catch {
			if (!signal.aborted) failedInput = values;
		}
	}

	// Only draft edits invalidate a check. Payment and confirmation checkboxes are independent.
	$effect(() => {
		const values = input;
		if (!checking || failedInput === values) return;
		const controller = new AbortController();
		const timer = setTimeout(() => refreshChecks(values, controller.signal), 250);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	function selectProperty(id: string) {
		fields = applyPropertySelection(fields, id, { categories, keys, circles });
	}

	function selectCategory(id: string) {
		fields = applyCategorySelection(fields, id, { categories, keys, circles });
	}
</script>

<div class="review-layout">
	<section class="preview card" aria-label="Originaldokument">
		<div class="preview-head">
			<strong>{current.name}</strong>
			<Badge icon={false}>{current.facts.source}</Badge>
		</div>
		{#if isXml}
			<p class="muted small">Strukturierte E-Rechnung ({current.facts.source}).</p>
			{#if current.facts.evidence.length}
				<ul class="evidence">
					{#each current.facts.evidence as entry, i (i)}
						<li>{entry}</li>
					{/each}
				</ul>
			{/if}
			<a class="button secondary small" href="/dokumente/{current.id}/herunterladen"
				>XML herunterladen</a
			>
		{:else if isImage}
			<img src={fileUrl} alt={current.name} />
		{:else}
			<iframe src={fileUrl} title={current.name}></iframe>
		{/if}
		{#if current.facts.warnings.length}
			<Alert tone="warning">
				{#each current.facts.warnings as warning (warning)}<p>{warning}</p>{/each}
			</Alert>
		{/if}
		{#if current.hints.length}
			<ul class="muted small hints">
				{#each current.hints as hint (hint)}<li>{hint}</li>{/each}
			</ul>
		{/if}
	</section>

	<form
		class="card form"
		method="POST"
		action="?/review"
		use:enhance={({ formData, submitter }) => {
			saving = true;
			message = '';
			errorText = '';
			existingLink = undefined;
			const decision = submitter?.getAttribute('value') ?? 'save';
			formData.set('decision', decision);
			formData.set('fields', input);
			return async ({ result }) => {
				saving = false;
				if (result.type === 'failure') {
					// Another booking can change the warnings while this form is open.
					if (decision === 'accept') checkedInput = '';
					errorText = String(result.data?.error ?? 'Speichern fehlgeschlagen.');
					existingLink =
						typeof result.data?.existing === 'string' ? result.data.existing : undefined;
					return;
				}
				if (result.type === 'success') {
					message = String(result.data?.notice ?? 'Gespeichert.');
					if (decision === 'accept' || decision === 'dismiss') {
						await invalidateAll();
						await goto(resolve('/betriebskosten/belege/eingang'), { invalidateAll: true });
					} else {
						await invalidateAll();
					}
				}
			};
		}}
	>
		<input type="hidden" name="id" value={current.id} />
		<input type="hidden" name="revision" value={current.revision} />

		<Field label="Lieferant">
			<input type="text" bind:value={fields.supplier} maxlength="200" />
		</Field>
		<Field label="Rechnungsnummer">
			<input type="text" bind:value={fields.number} maxlength="100" />
		</Field>
		<Field label="Rechnungsdatum">
			<input type="date" bind:value={fields.invoiceDate} />
		</Field>
		<Field label="Bruttobetrag in €">
			<input type="text" inputmode="decimal" bind:value={fields.total} />
		</Field>
		<Field label="Leistung von">
			<input type="date" bind:value={fields.periodStart} />
		</Field>
		<Field label="Leistung bis">
			<input type="date" bind:value={fields.periodEnd} />
		</Field>
		<div class="form-wide">
			<Field label="Beschreibung">
				<input type="text" bind:value={fields.description} maxlength="200" />
			</Field>
		</div>
		<Field label="Objekt">
			<select value={fields.propertyId} onchange={(e) => selectProperty(e.currentTarget.value)}>
				<option value="">Bitte wählen</option>
				{#each properties as property (property.id)}
					<option value={property.id}>{property.name}</option>
				{/each}
			</select>
		</Field>
		<Field label="Kostenart">
			<select value={fields.categoryId} onchange={(e) => selectCategory(e.currentTarget.value)}>
				<option value="">Bitte wählen</option>
				{#each categories as category (category.id)}
					<option value={category.id}>{category.name}</option>
				{/each}
			</select>
		</Field>
		<Field label="Umlageschlüssel">
			<select bind:value={fields.allocationKeyId}>
				<option value="">Bitte wählen</option>
				{#each propertyKeys as key (key.id)}
					<option value={key.id}>{key.name}</option>
				{/each}
			</select>
		</Field>
		{#if propertyCircles.length || missingCircle}
			<Field label="Abrechnungskreis">
				<select bind:value={fields.billingCircleId}>
					{#if missingCircle}
						<option value={fields.billingCircleId} disabled>Entfallen – bitte neu wählen</option>
					{/if}
					<option value="">Alle Einheiten</option>
					{#each propertyCircles as circle (circle.id)}
						<option value={circle.id}>{circle.name}</option>
					{/each}
				</select>
			</Field>
		{/if}
		<div class="form-wide">
			<label class="inline">
				<input type="checkbox" bind:checked={fields.allocable} />
				Umlagefähig
			</label>
		</div>

		{#if failedInput === input}
			<div class="form-wide">
				<Alert tone="danger">
					<p>Die Hinweise konnten nicht aktualisiert werden.</p>
					<button type="button" class="secondary small" onclick={() => (failedInput = '')}
						>Erneut prüfen</button
					>
				</Alert>
			</div>
		{:else if !checking && checks.duplicate}
			<div class="form-wide">
				<Alert tone="danger">
					<p>
						Diese Rechnungsnummer wurde bereits unter „{checks.duplicate.name}“ übernommen.
						{#if checks.duplicate.item}
							<a href="/betriebskosten/belege/{checks.duplicate.item}">Beleg öffnen</a>
						{/if}
					</p>
				</Alert>
			</div>
		{/if}

		{#if !checking && checks.warnings.length}
			<div class="form-wide">
				<Alert tone="warning">
					{#each checks.warnings as warning (warning)}<p>{warning}</p>{/each}
					<label class="inline">
						<input type="checkbox" name="confirm" value={checks.confirmation} />
						Hinweise geprüft, trotzdem übernehmen
					</label>
				</Alert>
			</div>
		{/if}

		{#if checks.payments.length}
			<details class="form-wide payments" {...checks.payments.length > 0 ? { open: true } : {}}>
				<summary>Passende Ausgaben verknüpfen ({checks.payments.length})</summary>
				<ul class="payment-list">
					{#each checks.payments as payment (payment.id)}
						<li>
							<label class="inline">
								<input
									type="checkbox"
									name="payment"
									value={payment.id}
									bind:group={selectedPayments}
								/>
								<span>
									{formatDate(payment.date)} · {payment.description} ·
									<Money cents={payment.amount} />
								</span>
							</label>
						</li>
					{/each}
				</ul>
			</details>
		{/if}

		{#if errorText}
			<div class="form-wide">
				<Alert tone="danger">
					<p>
						{errorText}
						{#if existingLink}<a href="/betriebskosten/belege/{existingLink}">Beleg öffnen</a>{/if}
					</p>
				</Alert>
			</div>
		{/if}
		{#if message}
			<div class="form-wide"><p role="status">{message}</p></div>
		{/if}

		<div class="form-actions form-wide">
			<button
				type="submit"
				value="accept"
				disabled={saving || checking || missingCircle || !!checks.duplicate}
			>
				Als Beleg übernehmen
			</button>
			<button type="submit" class="secondary" value="save" disabled={saving}>
				Entwurf speichern
			</button>
			<button type="submit" class="secondary" value="dismiss" disabled={saving}>
				Nur ablegen
			</button>
		</div>
	</form>
</div>

<style>
	.review-layout {
		display: grid;
		gap: 1.5rem;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		align-items: start;
	}
	@media (max-width: 56rem) {
		.review-layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.preview-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 0.75rem;
		overflow-wrap: anywhere;
	}
	iframe,
	img {
		width: 100%;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
	}
	iframe {
		height: 36rem;
	}
	img {
		display: block;
		max-height: 36rem;
		object-fit: contain;
	}
	.evidence,
	.hints,
	.payment-list {
		margin: 0.75rem 0 0;
		padding-left: 1.25rem;
	}
	.payment-list {
		list-style: none;
		padding-left: 0;
	}
	.payments summary {
		cursor: pointer;
		font-weight: 600;
	}
</style>
