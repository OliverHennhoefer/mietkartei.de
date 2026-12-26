<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { optionalNavSections } from '#lib/navigation.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const themeOptions = [
		{ value: 'system', label: 'Wie das Gerät' },
		{ value: 'light', label: 'Hell' },
		{ value: 'dark', label: 'Dunkel' }
	] as const;

	const amountOptions = [
		{ value: 'comma', label: 'Mit Komma: 600 = 600,00 €' },
		{ value: 'datev', label: 'Wie DATEV: 600 = 6,00 €' }
	] as const;
</script>

<PageHeader title="Darstellung" />

<form
	method="POST"
	use:enhance={() =>
		({ update }) =>
			update({ reset: false })}
>
	<fieldset class="themes">
		<legend>Farben</legend>
		{#each themeOptions as option (option.value)}
			<label class="inline">
				<input
					type="radio"
					name="theme"
					value={option.value}
					checked={data.theme === option.value}
				/>
				{option.label}
			</label>
		{/each}
	</fieldset>
	<p class="muted hint">
		„Wie das Gerät“ folgt dem hellen oder dunklen Modus deines Computers oder Handys.
	</p>
	<fieldset class="themes">
		<legend>Beträge eingeben</legend>
		{#each amountOptions as option (option.value)}
			<label class="inline">
				<input
					type="radio"
					name="amounts"
					value={option.value}
					checked={data.amountInput === option.value}
				/>
				{option.label}
			</label>
		{/each}
	</fieldset>
	<p class="muted hint">
		Wie DATEV tippst du Beträge ohne Komma, die letzten zwei Ziffern sind die Cent: 60000 für 600,00
		€. Mit Komma oder Punkt („600,50“, „1.200“) liest mietkartei den Betrag wie gewohnt. Die
		Einstellung gilt nur für dich.
	</p>
	<label class="inline">
		<input type="checkbox" name="showPropertyMaps" checked={data.showPropertyMaps} />
		Karte bei den Objekten zeigen
	</label>
	<p class="muted hint">
		Jedes Objekt erscheint in der Liste mit einer kleinen Straßenkarte seiner Umgebung. Dafür fragt
		mietkartei einmal je Adresse beim Geocoder von OpenStreetMap (Nominatim) nach, wo das Objekt
		liegt; übermittelt wird nur die Adresse des Objekts. Bis dahin zeigt die Karte die Gegend der
		Postleitzahl. Die Karten selbst kommen von mietkartei, nicht von anderen Diensten.
	</p>
	{#if data.assistant}
		<label class="inline">
			<input type="checkbox" name="showAssistant" checked={data.showAssistant} />
			Hilfe-Assistent unten rechts zeigen
		</label>
		<p class="muted hint">
			Der Assistent beantwortet Fragen zur Bedienung und zur Vermietung aus der Dokumentation.
			Ausgeblendet verschwindet sein Knopf; die Einstellung gilt nur für dich.
		</p>
	{/if}
	<fieldset class="sections">
		<legend>Bereiche in der Seitenleiste</legend>
		{#each optionalNavSections as section (section.href)}
			<label class="inline">
				<input
					type="checkbox"
					name="navSection"
					value={section.href}
					checked={!data.hiddenNavSections.includes(section.href)}
				/>
				{section.label}
			</label>
		{/each}
	</fieldset>
	<p class="muted hint">
		Die ausgewählten Bereiche stehen direkt im Menü oder unter „Mehr Bereiche“. Sobald du zum
		Beispiel eine Bankverbindung anlegst, erscheint „Bank“ direkt. Entfernst du ein Häkchen,
		verschwindet der Bereich für dich an beiden Stellen. Über direkte Links erreichst du ihn
		weiterhin.
	</p>
	{#if form?.saved}
		<Alert tone="success"><p>Gespeichert.</p></Alert>
	{/if}
	<div class="form-actions">
		<button type="submit">Speichern</button>
	</div>
</form>

<style>
	.themes {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1.5rem;
		border: 0;
		padding: 0;
		margin: 0;
	}
	.sections {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(11rem, 100%), 1fr));
		gap: 0.5rem 1.5rem;
		border: 0;
		padding: 0;
		margin: 0;
	}
	.themes legend,
	.sections legend {
		font-weight: 500;
		font-size: var(--text-sm);
		padding: 0;
		margin-bottom: 0.5rem;
	}
	.hint {
		margin: 0.4rem 0 1.25rem;
		font-size: var(--text-sm);
	}
</style>
