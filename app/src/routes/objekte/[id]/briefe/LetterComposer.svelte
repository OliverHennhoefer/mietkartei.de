<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { onMount, tick, untrack } from 'svelte';
	import Alert from '#lib/components/Alert.svelte';
	import Field from '#lib/components/Field.svelte';
	import LetterSheet from '#lib/components/LetterSheet.svelte';
	import {
		changedLetterData,
		draftError,
		examples,
		MAX_BODY,
		MAX_LETTERS,
		MAX_SUBJECT,
		mergeLetter,
		placeholders
	} from '#lib/domain/correspondence.ts';
	import { blocksOf } from '#lib/domain/letters.ts';
	import type { PageProps } from './$types';

	let { data, form, leaseId }: Pick<PageProps, 'data' | 'form'> & { leaseId: string | null } =
		$props();

	// Only a single lease or the one the landlord came from starts checked.
	let selected = $state(
		untrack(() =>
			data.recipients
				.filter((r) => (leaseId ? r.leaseId === leaseId : data.recipients.length === 1))
				.map((r) => r.version)
		)
	);
	const recipients = $derived(data.recipients.filter((r) => selected.includes(r.version)));
	// A refresh can drop a checked address from the form. Never submit the remaining
	// subset until the landlord has reviewed the selection.
	const selectionChanged = $derived(recipients.length !== selected.length);
	let submitError = $state<string>();
	let viewed = $state('');
	const current = $derived(recipients.find((r) => r.version === viewed) ?? recipients[0]);
	let template = $state('');
	let name = $state('');
	let subject = $state('');
	let body = $state('{{Anrede}}\n\n');
	const saved = $derived(data.templates.find((t) => t.id === template));
	const draft = $derived({ subject, body });
	const problem = $derived(draftError(draft));
	const preview = $derived(current && mergeLetter(draft, data.sender, current));
	const incomplete = $derived(recipients.find((r) => !r.address));
	const fileForm = $props.id();
	// Choosing a template needs the change handler. Keep the controls disabled during
	// hydration as well as submission so an early selection cannot silently disappear.
	let pending = $state(true);
	onMount(() => {
		pending = false;
	});
	let subjectInput: HTMLInputElement;
	let bodyInput: HTMLTextAreaElement;
	let inSubject = $state(false);
	let dirty = $state(false);

	function useTemplate(select: HTMLSelectElement) {
		const id = select.value;
		if (dirty && !confirm('Den aktuellen Brieftext durch die neue Vorlage ersetzen?')) {
			select.value = template;
			return;
		}
		dirty = false;
		const choice =
			data.templates.find((t) => t.id === id) ?? examples.find((_, i) => id === `example-${i}`);
		template = id;
		name = choice?.name ?? '';
		subject = choice?.subject ?? '';
		body = choice?.body ?? '{{Anrede}}\n\n';
	}

	// Keep the last text field's caret even when the button itself receives focus.
	function insert(field: string) {
		dirty = true;
		const input = inSubject ? subjectInput : bodyInput;
		input.setRangeText(`{{${field}}}`, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
		if (inSubject) subject = input.value;
		else body = input.value;
		input.focus();
	}

	const submit: SubmitFunction = ({ action, cancel, formElement }) => {
		if (
			pending ||
			(action.search === '?/delete' &&
				!confirm(
					`Vorlage „${saved?.name}“ für das ganze Konto löschen? Abgelegte Briefe bleiben erhalten.`
				))
		) {
			cancel();
			return;
		}
		pending = true;
		return async ({ update, result }) => {
			try {
				// A named action has its own query. Stay on ?vertrag=… so the composer
				// retains both the selected lease and the draft through template changes.
				if (!formElement.isConnected) return;
				// Refresh on failures too, so a stale address can be corrected in this draft.
				const filing = action.search === '?/file';
				await update({
					reset: false,
					navigate: false,
					refreshAll: result.type === 'success' || filing
				});
				await tick();
				submitError = filing && selectionChanged ? undefined : form?.message;
				if (result.type !== 'success') return;
				if (form?.saved) {
					template = form.saved;
					dirty = false;
				}
				if (form?.deleted) {
					template = '';
					dirty = true;
				}
				if (form?.filed) {
					selected = [];
					dirty = false;
					await tick();
					document.getElementById('ablage')?.focus();
				}
			} finally {
				pending = false;
			}
		};
	};
</script>

{#snippet correctAddress(href: string, label: string)}
	<a {href} target="_blank" rel="noopener">{label} (neuer Tab)</a>
	<button type="button" class="link" disabled={pending} onclick={() => invalidateAll()}
		>Adressen aktualisieren</button
	>
{/snippet}

{#if !data.complete}
	<Alert tone="warning">
		<p>
			Für die Ablage fehlt die vollständige Absenderadresse.
			{@render correctAddress('/einstellungen/profil', 'Vermieterdaten ergänzen')}
		</p>
	</Alert>
{/if}

<div class="composer">
	<section class="card stack" aria-label="Brief schreiben">
		<Field label="Briefvorlage">
			<select
				value={template}
				onchange={(event) => useTemplate(event.currentTarget)}
				disabled={pending}
			>
				<option value="">Eigener Brief</option>
				{#if data.templates.length}
					<optgroup label="Eigene Vorlagen">
						{#each data.templates as item (item.id)}<option value={item.id}>{item.name}</option
							>{/each}
					</optgroup>
				{/if}
				<optgroup label="Beispiele">
					{#each examples as example, i (example.name)}<option value="example-{i}"
							>{example.name}</option
						>{/each}
				</optgroup>
			</select>
		</Field>
		<Field label="Betreff">
			<input
				bind:this={subjectInput}
				bind:value={subject}
				oninput={() => (dirty = true)}
				onfocus={() => (inSubject = true)}
				maxlength={MAX_SUBJECT}
				disabled={pending}
			/>
		</Field>
		<Field label="Brieftext" note="Grußformel und Vermietername stehen automatisch unter dem Text.">
			<textarea
				bind:this={bodyInput}
				bind:value={body}
				oninput={() => (dirty = true)}
				onfocus={() => (inSubject = false)}
				rows="7"
				maxlength={MAX_BODY}
				disabled={pending}></textarea>
		</Field>
		<div>
			<p class="muted small">
				Platzhalter in {inSubject ? 'den Betreff' : 'den Brieftext'} einfügen
			</p>
			<div class="tokens">
				{#each placeholders as field (field)}
					<button
						class="secondary small"
						type="button"
						disabled={pending}
						onclick={() => insert(field)}>{field}</button
					>
				{/each}
			</div>
		</div>
		{#if problem && subject && body && !current}
			<p class="error" role="alert">{problem}</p>
		{/if}
		<details>
			<summary>{saved ? 'Vorlage bearbeiten' : 'Als Vorlage speichern'}</summary>
			<form class="stack" method="POST" action="?/save" use:enhance={submit}>
				<input type="hidden" name="subject" value={subject} />
				<input type="hidden" name="body" value={body} />
				<Field
					label="Name der Vorlage"
					note="Die Vorlage steht für alle Objekte dieses Kontos zur Verfügung."
				>
					<input name="name" bind:value={name} maxlength="80" required disabled={pending} />
				</Field>
				<div class="row">
					<button
						class="secondary small"
						name="templateId"
						value={saved?.id ?? ''}
						disabled={pending || !!problem}
						>{saved ? 'Vorlage aktualisieren' : 'Vorlage speichern'}</button
					>
					{#if saved}
						<button class="secondary small" disabled={pending || !!problem}
							>Als Kopie speichern</button
						>
						<button
							class="danger small"
							name="templateId"
							value={saved.id}
							formaction="?/delete"
							formnovalidate
							disabled={pending}>Vorlage löschen</button
						>
					{/if}
				</div>
				{#if form?.saved || form?.deleted}
					<Alert tone="success"
						><p>
							{form.saved
								? 'Vorlage gespeichert.'
								: 'Vorlage gelöscht. Der Text steht noch im Entwurf.'}
						</p></Alert
					>
				{/if}
			</form>
		</details>
		{#if submitError || selectionChanged}
			<Alert tone="danger">
				<p>{submitError ?? changedLetterData}</p>
			</Alert>
		{/if}
		{#if data.recipients.length}
			<form class="stack" id={fileForm} method="POST" action="?/file" use:enhance={submit}>
				<input type="hidden" name="subject" value={subject} />
				<input type="hidden" name="body" value={body} />
				<div class="row">
					<strong>Empfänger ({recipients.length} von {data.recipients.length})</strong>
					{#if data.recipients.length > 1}
						<button
							type="button"
							class="secondary small"
							disabled={pending}
							onclick={() =>
								(selected = recipients.length ? [] : data.recipients.map((r) => r.version))}
							>{recipients.length ? 'Auswahl aufheben' : 'Alle auswählen'}</button
						>
					{/if}
				</div>
				<div class="choices">
					{#each data.recipients as r (r.version)}
						<label class="inline">
							<input
								type="checkbox"
								name="recipient"
								value={r.version}
								bind:group={selected}
								disabled={pending}
							/>
							{r.fields.Mieter} · {r.fields.Einheit}
						</label>
					{/each}
				</div>
				{#if incomplete}
					<p class="error">
						Die Postanschrift für {incomplete.fields.Mieter} ist unvollständig.
						{@render correctAddress(`/vertraege/${incomplete.leaseId}`, 'Mietvertrag öffnen')}
					</p>
				{/if}
				{#if recipients.length > MAX_LETTERS}
					<p class="error">Wähle höchstens {MAX_LETTERS} Verträge auf einmal.</p>
				{/if}
			</form>
		{:else}
			<p class="muted">Für dieses Objekt gibt es keinen laufenden Mietvertrag mit Empfänger.</p>
		{/if}
	</section>
	<section class="preview" aria-label="Briefvorschau">
		{#if recipients.length > 1}
			<Field label="Vorschau für">
				<select value={current?.version} onchange={(event) => (viewed = event.currentTarget.value)}>
					{#each recipients as r (r.version)}<option value={r.version}
							>{r.fields.Mieter} · {r.fields.Einheit}</option
						>{/each}
				</select>
			</Field>
		{:else}
			<strong>Vorschau</strong>
		{/if}
		{#if preview?.ok}
			<LetterSheet readOnly letter={{ ...preview.letter, blocks: blocksOf(preview.letter) }} />
		{:else}
			<p class="muted">
				{preview
					? preview.message
					: 'Wähle einen Mietvertrag, um den Brief mit Anschrift und Anrede zu prüfen.'}
			</p>
		{/if}
		{#if data.recipients.length}
			<div class="stack">
				<p class="muted small">
					Jeder ausgewählte Mietvertrag erhält eine eigene PDF in der Ablage. Du entscheidest später
					über Versand oder Freigabe.
				</p>
				<button
					form={fileForm}
					disabled={pending ||
						selectionChanged ||
						!preview?.ok ||
						!!incomplete ||
						!data.complete ||
						recipients.length > MAX_LETTERS}
					>{recipients.length > 1
						? `${recipients.length} Briefe als PDFs ablegen`
						: 'Brief als PDF ablegen'}</button
				>
			</div>
		{/if}
	</section>
</div>

<style>
	.composer {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(25rem, 100%), 1fr));
		gap: 1.5rem;
		align-items: start;
	}
	.tokens {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		margin-top: 0.5rem;
	}
	.preview {
		background: var(--color-subtle);
		border-radius: var(--radius);
		padding: 1rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.preview > p {
		margin-top: 1rem;
	}
	section p {
		margin: 0;
	}
	.preview > .stack {
		margin-top: 1rem;
	}
	summary {
		cursor: pointer;
		font-weight: 500;
		font-size: var(--text-sm);
	}
	details form {
		margin-top: 1rem;
	}
	.choices {
		display: grid;
		gap: 0.75rem;
		max-height: 14rem;
		overflow: auto;
		padding: 0.25rem;
		overflow-wrap: anywhere;
	}
	.stack {
		grid-template-columns: minmax(0, 1fr);
		gap: 1rem;
	}
</style>
