<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import Alert from '#lib/components/Alert.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { formatCents } from '#lib/money.ts';
	import { regionLabels, type Target, type Allocation } from '#lib/domain/receipt-rules.ts';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	const viewOnly = $derived(data.role === 'viewer');
	const editing = $derived(data.selected || page.url.searchParams.has('neu'));
	const property = (id: string) =>
		data.properties.find((p) => p.id === id)?.name ?? 'Archiviertes Objekt';
	const category = (id: string) => data.categories.find((c) => c.id === id);
	const allocation = (a: Allocation) =>
		[
			category(a.categoryId)?.name,
			data.keys.find((k) => k.id === a.allocationKeyId)?.name,
			data.circles.find((c) => c.id === a.billingCircleId)?.name,
			a.allocable ? 'umlagefähig' : 'nicht umlagefähig'
		]
			.filter(Boolean)
			.join(' · ');
	let propertyId = $state(untrack(() => data.selected?.propertyId ?? ''));
	let categoryId = $state(untrack(() => data.selected?.categoryId ?? ''));
	let selected = $state<string[]>([]);
	let changed = $state(false);
	let busy = $state(false);
	$effect(() => {
		const current = data.selected;
		propertyId = current?.propertyId ?? '';
		categoryId = current?.categoryId ?? '';
		selected = [];
		changed = false;
	});
	const count = $derived(selected.length);
	const root = '/betriebskosten/belege/eingang/regeln';
</script>

<svelte:head><title>Regeln & Vorlagen · mietkartei</title></svelte:head>
<div class="toolbar">
	<a href={editing ? root : '/betriebskosten/belege/eingang'}
		>← {editing ? 'Alle Regeln' : 'Belegeingang'}</a
	>
	{#if !editing && !viewOnly}<a class="button secondary" href="?neu=1">Zuordnungsregel anlegen</a
		>{/if}
</div>
<h2>
	{editing
		? data.auto
			? 'XML-Folgeregel'
			: data.selected?.id
				? 'Zuordnung bearbeiten'
				: 'Zuordnung merken'
		: 'Regeln & Vorlagen'}
</h2>
{#if form && 'error' in form && form.error}<Alert tone="danger">{form.error}</Alert>{/if}
{#if form && 'notice' in form && form.notice}<Alert tone="success">{form.notice}</Alert>{/if}
{#if !editing}
	<h3>Zuordnungen</h3>
	<p>Diese Regeln schlagen Angaben vor. Du prüfst die Rechnung vor der Übernahme.</p>
	{#each data.saved as r (r.id)}
		<a class="line" href="?regel={r.id}">
			<span
				><strong>{r.supplier}</strong> · {r.description || 'Alle Leistungen'}<small
					>{property(r.propertyId)} · {allocation(r)}</small
				></span
			>
			<span>{r.paused ? 'Pausiert' : r.regions ? 'Mit Vorlage' : 'Vorschlag'} →</span></a
		>
	{:else}<p class="muted">
			Wähle beim Prüfen „Zuordnung für künftige Rechnungen merken“ oder lege hier eine Regel an.
		</p>{/each}
	<h3>Automatische Folgerechnungen</h3>
	<p>
		Diese Regeln gelten nur für geprüfte XML-Rechnungen mit gleichbleibenden Daten und direkt
		anschließendem Zeitraum.
	</p>
	{#each data.autos as r (r.id)}
		<a class="line" href="?xml={r.id}"
			><span
				><strong>{r.supplier}</strong> · {formatCents(r.amount)}<small
					>{property(r.propertyId)} · {r.description} · {allocation(r)}</small
				></span
			><span>{r.paused ? 'Pausiert' : 'Aktiv'} →</span></a
		>
	{:else}<p class="muted">Noch keine Folgeregel eingerichtet.</p>{/each}
{:else}
	{@const r = data.selected}
	{#key r?.revision}
		<form
			method="POST"
			action="?/change"
			class="card"
			oninput={() => (changed = true)}
			use:enhance={({ formData, cancel }) => {
				if (
					formData.get('decision') === 'delete' &&
					!window.confirm('Regel löschen? Vorhandene Belege bleiben erhalten.')
				) {
					cancel();
					return;
				}
				busy = true;
				return async ({ update }) => {
					try {
						await update({ reset: false, navigate: false });
					} finally {
						busy = false;
					}
				};
			}}
		>
			<input type="hidden" name="id" value={r?.id ?? ''} /><input
				type="hidden"
				name="revision"
				value={r?.revision ?? ''}
			/>
			{#if data.auto}
				<input type="hidden" name="automatic" value="1" />
				<strong
					>{data.auto.supplier} · {data.auto.description} · {formatCents(data.auto.amount)}</strong
				>
				<p>
					{property(propertyId)} · Nächster Zeitraum {formatDate(data.auto.next)} – {formatDate(
						data.auto.end
					)}
				</p>
				<p class="muted">
					Nur die Verteilung künftiger Rechnungen ändert sich. Für andere Beträge oder Leistungen
					prüfe die nächste XML-Rechnung und aktiviere dort eine neue Regel. <a
						href="/betriebskosten/belege/{data.auto.itemId}">Letzter Beleg</a
					>
				</p>
			{/if}
			{#if r?.paused}<p>
					<strong>Pausiert</strong> · Gespeicherte Änderungen wirken erst nach dem Aktivieren.
				</p>{/if}
			<fieldset disabled={busy || viewOnly}>
				{#if !data.auto}
					<label
						>Lieferant<input
							name="supplier"
							required
							maxlength="200"
							value={r?.supplier ?? ''}
						/></label
					>
					<label
						>Beschreibung<input
							name="description"
							maxlength="200"
							value={r?.description ?? ''}
							placeholder="Leer für alle Leistungen"
						/></label
					>
					<label
						>Objekt<select name="propertyId" required bind:value={propertyId}
							><option value="">Bitte wählen</option>{#each data.properties as p (p.id)}<option
									value={p.id}>{p.name}</option
								>{/each}</select
						></label
					>
				{/if}
				<label
					>Kostenart<select name="categoryId" required bind:value={categoryId}
						><option value="">Bitte wählen</option>{#each data.categories as c (c.id)}<option
								value={c.id}>{c.name}</option
							>{/each}</select
					></label
				>
				<label
					>Umlageschlüssel<select required name="allocationKeyId"
						><option value="">Bitte wählen</option
						>{#each data.keys.filter((k) => !k.propertyId || k.propertyId === propertyId) as k (k.id)}<option
								value={k.id}
								selected={r?.allocationKeyId === k.id}>{k.name}</option
							>{/each}</select
					></label
				>
				{#if data.circles.some((c) => c.propertyId === propertyId)}
					<label
						>Abrechnungskreis<select name="billingCircleId"
							><option value="">Alle Einheiten</option
							>{#each data.circles.filter((c) => c.propertyId === propertyId) as c (c.id)}<option
									value={c.id}
									selected={r?.billingCircleId === c.id}>{c.name}</option
								>{/each}</select
						></label
					>
				{/if}
				<label class="check"
					><input
						type="checkbox"
						name="allocable"
						checked={r?.allocable && category(categoryId)?.allocable}
						disabled={!category(categoryId)?.allocable}
					/> Auf Mieter umlegen</label
				>
				{#if data.spelling}
					<div class="full">
						<strong>Gemerkte Schreibweise</strong>
						<p>
							Bei „{data.spelling}“ schlägt mietkartei für PDFs und Bilder die oben eingetragenen
							Angaben vor.
						</p>
						<label class="check"
							><input type="checkbox" name="forget" /> Schreibweise vergessen</label
						>
					</div>
				{/if}
				{#if data.regions}
					<div class="full">
						<strong>Vorlage anpassen</strong>
						<p class="muted">
							Wähle die Markierungen aus, die du entfernen möchtest. Neue Bereiche markierst du beim
							Prüfen im Beleg.
						</p>
						{#each Object.entries(data.regions) as [key, box] (key)}
							<label class="check"
								><input type="checkbox" name="removeRegion" value={key} />{regionLabels[
									key as Target
								]} auf Seite {box.page} entfernen</label
							>
						{/each}
					</div>
				{/if}
				{#if !viewOnly}<div class="full actions">
						<button name="decision" value="save">Regel speichern</button>
						{#if r?.id}
							<button
								class="secondary"
								disabled={changed}
								name="decision"
								value={r.paused ? 'resume' : 'pause'}
								formnovalidate>{r.paused ? 'Aktivieren' : 'Pausieren'}</button
							>
							<button class="secondary" name="decision" value="delete" formnovalidate
								>Regel löschen</button
							>
						{/if}
					</div>{/if}
			</fieldset>
		</form>
		{#if r}
			<h3>{data.auto ? 'Vergleichbare Belege' : 'Frühere Belege prüfen'} ({data.past.length})</h3>
			{#if changed}<p>Speichere die Regel, um die Vorschau zu aktualisieren.</p>
			{:else if data.auto}<p class="muted">
					Gleicher Lieferant, Objekt, Leistung und Betrag. Für die automatische Übernahme prüft
					mietkartei zusätzlich die XML-Daten. Frühere Belege bleiben unverändert.
				</p>
			{:else}<p class="muted">Neue Zuordnung · {allocation(r)}</p>{/if}
			{#if !changed && data.past.length}
				{@const individual =
					category(r.categoryId)?.consumptionBased ||
					data.keys.some((k) => k.id === r.allocationKeyId && k.kind === 'direct')}
				{@const apply = !data.auto && !!r.id && !r.paused && !viewOnly && !individual}
				{#if individual}<p class="muted">
						Verbrauchsabhängige Kosten und direkte Zuordnungen bitte am jeweiligen Beleg prüfen.
					</p>{/if}
				<form
					method="POST"
					action="?/change"
					use:enhance={({ cancel }) => {
						if (
							!window.confirm(
								`Zuordnung für ${count} ausgewählte Belege ändern? Die Beträge bleiben gleich.`
							)
						) {
							cancel();
							return;
						}
						busy = true;
						return async ({ update }) => {
							try {
								await update({ navigate: false });
							} finally {
								busy = false;
							}
						};
					}}
				>
					<input type="hidden" name="id" value={r.id} /><input
						type="hidden"
						name="revision"
						value={r.revision}
					/>
					{#each data.past as p (p.id)}
						{@const same =
							p.categoryId === r.categoryId &&
							p.allocationKeyId === r.allocationKeyId &&
							p.billingCircleId === r.billingCircleId &&
							p.allocable === r.allocable}
						<div class="line">
							<label class="check"
								>{#if apply}<input
										type="checkbox"
										name="selected"
										value={p.token}
										bind:group={selected}
										disabled={same || !!p.blocked}
									/>{/if}
								<span
									>{p.description} · {formatCents(p.amount)}<small
										>{formatDate(p.start)} – {formatDate(p.end)} · {allocation(p)}</small
									>
									{#if p.blocked || same}<small>{p.blocked || 'Schon zugeordnet'}</small>{/if}</span
								></label
							>
							<a href="/betriebskosten/belege/{p.id}">Beleg öffnen</a>
						</div>
					{/each}
					{#if apply}<div class="actions">
							<button name="decision" value="apply" disabled={!count || count > 30 || busy}
								>Auswahl aktualisieren ({count})</button
							>
							{#if count > 30}<span>Höchstens 30 Belege pro Änderung.</span>{/if}
						</div>{/if}
				</form>
			{/if}
		{/if}
	{/key}
{/if}

<style>
	h3 {
		margin-top: 2rem;
	}
	.line,
	.actions,
	.check {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	.line {
		justify-content: space-between;
		flex-wrap: wrap;
		border-bottom: 1px solid var(--color-border);
		padding: 1rem 0;
		text-decoration: none;
		overflow-wrap: anywhere;
	}
	.line span,
	.check {
		min-width: 0;
	}
	small {
		display: block;
		color: var(--color-muted);
		margin-top: 0.3rem;
	}
	fieldset {
		margin: 0;
		padding: 0;
		min-width: 0;
		border: 0;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(18rem, 100%), 1fr));
		gap: 1rem;
	}
	label,
	select,
	input {
		min-width: 0;
		max-width: 100%;
	}
	.full {
		grid-column: 1/-1;
	}
	.actions {
		flex-wrap: wrap;
		margin-top: 1rem;
	}
</style>
