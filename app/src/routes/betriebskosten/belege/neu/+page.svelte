<script lang="ts">
	import CreateButton from '#lib/components/CreateButton.svelte';
	import { page } from '$app/state';
	import CostItemForm from '#lib/components/CostItemForm.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { FreshForm } from '#lib/fresh-form.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The prefill query stays in the URL when the form comes back with errors.
	const action = $derived(`${page.url.search ? `${page.url.search}&` : '?'}/create`);

	// "Speichern und nächsten Beleg" redirects back here; the next item starts empty.
	const fresh = new FreshForm();
</script>

<div class="toolbar">
	<a href="/betriebskosten/belege">← Alle Belege</a>
</div>

<h2>Beleg erfassen</h2>

{#if data.properties.length === 0}
	<EmptyState title="Noch kein Objekt" text="Belege gehören zu einem Objekt. Lege zuerst eines an.">
		<CreateButton href="/objekte/neu" label="Objekt anlegen" />
	</EmptyState>
{:else}
	<p class="muted">
		Umlageschlüssel und Abrechnungskreis übernimmt der Beleg aus der Kostenart. Mit „Speichern und
		nächsten Beleg“ bleiben Objekt und Zeitraum für den nächsten Beleg erhalten.
	</p>
	{#key fresh.visit}
		<CostItemForm
			{action}
			properties={data.properties}
			categories={data.categories}
			keys={data.keys}
			circles={data.circles}
			prefill={data.prefill}
			history={data.history}
			associationKeys={data.associationKeys}
			errors={form?.errors}
			values={form?.values}
			paidOnError={form && 'paidOnError' in form
				? (form.paidOnError as string | undefined)
				: undefined}
			withPayment
			paymentHint={data.hasBankAccount
				? 'Nur wenn das Geld nicht von einem importierten Konto kam; sonst ordne den Umsatz unter Bank zu. Leer lassen bei Abschlägen oder wenn noch nicht bezahlt.'
				: undefined}
			withNext
		/>
	{/key}
{/if}
