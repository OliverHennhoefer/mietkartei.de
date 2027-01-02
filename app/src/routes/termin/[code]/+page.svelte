<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import Field from '#lib/components/Field.svelte';
	import GuestFooter from '#lib/components/GuestFooter.svelte';
	import type { PageProps } from './$types';

	// Opened from the QR code on an Aushang or a shared link, mostly on a phone: pick a slot,
	// leave a name and optionally contact details or a note, done.

	let { data, form }: PageProps = $props();
	let booking: HTMLDivElement;
	let submitting = $state(false);

	const submit: SubmitFunction = () => {
		submitting = true;
		return async ({ result, update }) => {
			try {
				// Another guest may have taken the slot while this form was open.
				await update({ refreshAll: result.type === 'failure' && result.status === 409 });
				if (result.type === 'failure') {
					booking.querySelector('.error')?.scrollIntoView({ block: 'center' });
				}
			} finally {
				submitting = false;
			}
		};
	};

	const values = $derived<Record<string, string | null>>(form?.values ?? {});
	const errors = $derived<Partial<Record<string, string>>>(form?.errors ?? {});
	const days = $derived.by(() => {
		if (data.state !== 'open') return [];
		const groups: {
			day: string;
			slots: ((typeof data.slots)[number] & { start: string; end: string })[];
		}[] = [];
		for (const slot of data.slots) {
			const [weekday, date, time] = slot.label.split(', ');
			const day = `${weekday}, ${date}`;
			const [start, end] = time.replace(/ Uhr$/, '').split('–');
			const entry = { ...slot, start, end };
			const group = groups.at(-1);
			if (group?.day === day) group.slots.push(entry);
			else groups.push({ day, slots: [entry] });
		}
		return groups;
	});
	const bookable = $derived(data.state === 'open' && data.slots.some((slot) => slot.free > 0));
	let chosen = $derived<string | undefined>(values.slotId || undefined);
	const submitLabel = $derived.by(() => {
		const label =
			data.state === 'open' ? data.slots.find((slot) => slot.id === chosen)?.label : undefined;
		if (!label) return 'Termin buchen';
		const [weekday, date, time] = label.split(', ');
		return `Termin am ${weekday} ${date.slice(0, 6)}, ${time} buchen`;
	});
</script>

<svelte:head>
	<title>{data.state === 'open' ? data.title : 'Termin buchen'} | mietkartei</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="booking" bind:this={booking}>
	{#if data.state !== 'open'}
		<h1>Termin buchen</h1>
		<p class={{ error: !!form }}>
			Dieser Link ist ungültig oder nicht mehr aktiv. Bitte prüfen Sie die Schreibweise oder wenden
			Sie sich an den Vermieter.
		</p>
	{:else}
		<h1>{data.title}</h1>

		<div class="offer">
			{#if data.address}<p class="offer-place">{data.address}</p>{/if}
			{#if data.note}<p class="offer-note">{data.note}</p>{/if}
			{#if data.contact}<p class="muted">Bei Rückfragen: {data.contact}</p>{/if}
		</div>

		{#if !bookable}
			<p class={{ error: !!form }}>
				Im Moment ist kein Termin frei. Schauen Sie später noch einmal vorbei oder wenden Sie sich
				{data.contact ? ` unter ${data.contact}` : ''} an den Vermieter.
			</p>
		{:else}
			<form method="POST" {@attach enhance(submit)}>
				<fieldset class="step">
					<legend><span class="step-number">1</span> Termin wählen</legend>
					{#if errors.slotId}<p class="error" role="alert">{errors.slotId}</p>{/if}
					{#each days as group (group.day)}
						<p class="day">{group.day}</p>
						<div class="slots">
							{#each group.slots as slot (slot.id)}
								<label class="slot" class:taken={slot.free === 0}>
									<input
										class="visually-hidden"
										type="radio"
										name="slotId"
										value={slot.id}
										disabled={slot.free === 0}
										bind:group={chosen}
										aria-label="{slot.label}{slot.free === 0 ? ', belegt' : ''}"
										required
									/>
									<span class="slot-time">{slot.start}</span>
									<span class="slot-note">{slot.free === 0 ? 'belegt' : `bis ${slot.end}`}</span>
								</label>
							{/each}
						</div>
					{/each}
				</fieldset>

				<fieldset class="step">
					<legend><span class="step-number">2</span> Ihre Angaben</legend>
					<div class="fields">
						<Field label="Vorname" error={errors.firstName}>
							<input
								name="firstName"
								maxlength="100"
								autocomplete="given-name"
								defaultValue={values.firstName ?? ''}
								aria-invalid={errors.firstName ? 'true' : undefined}
								required
							/>
						</Field>
						<Field label="Nachname" error={errors.lastName}>
							<input
								name="lastName"
								maxlength="100"
								autocomplete="family-name"
								defaultValue={values.lastName ?? ''}
								aria-invalid={errors.lastName ? 'true' : undefined}
								required
							/>
						</Field>
						<Field label="E-Mail (optional)" error={errors.email}>
							<input
								name="email"
								type="email"
								maxlength="254"
								inputmode="email"
								autocomplete="email"
								defaultValue={values.email ?? ''}
								aria-invalid={errors.email ? 'true' : undefined}
							/>
						</Field>
						<Field label="Telefon (optional)" error={errors.phone}>
							<input
								name="phone"
								type="tel"
								maxlength="50"
								autocomplete="tel"
								defaultValue={values.phone ?? ''}
								aria-invalid={errors.phone ? 'true' : undefined}
							/>
						</Field>
						<div class="wide-field">
							<Field label="Wohnung / Hinweis (optional)" error={errors.note}>
								<input
									name="note"
									maxlength="200"
									placeholder="z. B. 2. OG links"
									defaultValue={values.note ?? ''}
									aria-invalid={errors.note ? 'true' : undefined}
								/>
							</Field>
						</div>
					</div>
					<p class="muted small">
						Mit Ihrer E-Mail-Adresse oder Telefonnummer kann Ihr Vermieter Sie bei Änderungen
						erreichen.
					</p>
				</fieldset>

				<div class="submit">
					<button type="submit" disabled={submitting}
						>{submitting ? 'Termin wird gebucht …' : submitLabel}</button
					>
				</div>
			</form>
		{/if}

		<details class="notice">
			<summary>Datenschutzhinweis</summary>
			{#each data.notice as paragraph, index (index)}<p>{paragraph}</p>{/each}
		</details>
	{/if}
	<GuestFooter hosted={data.hosted} />
</div>

<style>
	.booking {
		max-width: 36rem;
		margin: 0 auto;
	}
	.offer {
		margin-bottom: 1.5rem;
	}
	.offer p {
		margin: 0.2rem 0;
	}
	.offer-place {
		font-weight: 600;
		font-size: 1.05rem;
	}
	.offer-note {
		white-space: pre-line;
	}
	.step {
		border: 0;
		padding: 0;
		margin: 0 0 1.75rem;
		min-width: 0;
	}
	.step legend {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 600;
		font-size: 1.15rem;
		margin-bottom: 0.75rem;
		padding: 0;
	}
	.step-number {
		display: inline-grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 50%;
		background: var(--color-text);
		color: var(--color-background);
		font-size: 0.85rem;
	}
	.day {
		margin: 0.75rem 0 0.4rem;
		font-weight: 600;
	}
	.slots {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 5.5rem), 1fr));
		gap: 0.5rem;
	}
	.slot {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target, 3rem);
		padding: 0.4rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
		cursor: pointer;
		font-variant-numeric: tabular-nums;
		font-size: 1.05rem;
		-webkit-tap-highlight-color: transparent;
	}
	.slot:hover:not(.taken) {
		border-color: var(--color-text);
	}
	.slot:has(input:checked) {
		background: var(--color-text);
		border-color: var(--color-text);
		color: var(--color-background);
	}
	.slot:has(input:focus-visible) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	.slot.taken {
		cursor: not-allowed;
		color: var(--color-muted);
		background: transparent;
		border-style: dashed;
	}
	.slot.taken .slot-time {
		text-decoration: line-through;
	}
	.slot-note {
		font-size: 0.75rem;
		opacity: 0.78;
	}
	.fields {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.75rem 1rem;
	}
	@media (max-width: 40rem), (width < 60rem) and (pointer: coarse) {
		.fields {
			grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
		}
	}
	.wide-field {
		grid-column: 1 / -1;
	}
	.submit button {
		width: 100%;
		min-height: var(--touch-target, 3rem);
		font-size: 1.05rem;
	}
	.error {
		color: var(--color-danger);
	}
	.notice {
		margin-top: 1.5rem;
		font-size: 0.9rem;
	}
	.notice summary {
		cursor: pointer;
		color: var(--color-muted);
	}
</style>
