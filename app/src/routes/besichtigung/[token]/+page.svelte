<script lang="ts">
	import { enhance } from '$app/forms';
	import Field from '#lib/components/Field.svelte';
	import GuestFooter from '#lib/components/GuestFooter.svelte';
	import Money from '#lib/components/Money.svelte';
	import { formatDate } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const values = $derived<Record<string, string | null>>(form?.values ?? {});
	const errors = $derived<Partial<Record<string, string>>>(form?.errors ?? {});
	// The slots by day: the label starts with the weekday and the date.
	const days = $derived.by(() => {
		if (data.state !== 'open') return [];
		const groups: { day: string; slots: typeof data.slots }[] = [];
		for (const slot of data.slots) {
			const [weekday, date, time] = slot.label.split(', ');
			const day = `${weekday}, ${date}`;
			const group = groups.at(-1);
			const entry = { ...slot, label: time };
			if (group?.day === day) group.slots.push(entry);
			else groups.push({ day, slots: [entry] });
		}
		return groups;
	});
	const bookable = $derived(data.state === 'open' && data.slots.some((slot) => slot.free > 0));
</script>

<svelte:head>
	<title>Besichtigung buchen | mietkartei</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="narrow">
	<h1>Besichtigung buchen</h1>

	{#if data.state !== 'open'}
		<p>
			Dieser Link gilt nicht mehr. Die Wohnung ist vergeben oder der Vermieter bietet keine Termine
			mehr an. Bitte wenden Sie sich an den Vermieter.
		</p>
	{:else}
		<div class="card offer">
			<p><strong>{data.offer.unit}</strong>, {data.offer.address}</p>
			<p>
				Kaltmiete <Money cents={data.offer.baseRent} />
				{#if data.offer.operatingCostPrepayment}
					· Betriebskosten <Money cents={data.offer.operatingCostPrepayment} />{/if}
				{#if data.offer.heatingCostPrepayment}
					· Heizkosten <Money cents={data.offer.heatingCostPrepayment} />{/if}
				{#if data.offer.availableFrom}· frei ab {formatDate(data.offer.availableFrom)}{/if}
			</p>
			<p class="muted">Vermieter: {data.landlordName}</p>
		</div>

		{#if !bookable}
			<p>
				Im Moment ist kein Termin frei. Schauen Sie später noch einmal vorbei oder wenden Sie sich
				an den Vermieter.
			</p>
		{:else}
			<form method="POST" use:enhance>
				<fieldset class="slots">
					<legend>Termin wählen</legend>
					{#if errors.slotId}<p class="error" role="alert">{errors.slotId}</p>{/if}
					{#each days as group (group.day)}
						<div class="day">
							<p class="day-label">{group.day}</p>
							<div class="day-slots">
								{#each group.slots as slot (slot.id)}
									<label class="slot" class:taken={slot.free === 0}>
										<input
											type="radio"
											name="slotId"
											value={slot.id}
											disabled={slot.free === 0}
											checked={values.slotId === slot.id}
											required
										/>
										<span>{slot.label}</span>
										{#if slot.free === 0}<span class="small">belegt</span>{/if}
									</label>
								{/each}
							</div>
						</div>
					{/each}
				</fieldset>
				<div class="card form">
					<Field label="Vorname" error={errors.firstName}>
						<input
							name="firstName"
							autocomplete="given-name"
							value={values.firstName ?? ''}
							required
						/>
					</Field>
					<Field label="Nachname" error={errors.lastName}>
						<input
							name="lastName"
							autocomplete="family-name"
							value={values.lastName ?? ''}
							required
						/>
					</Field>
					<Field label="E-Mail" error={errors.email}>
						<input name="email" type="email" autocomplete="email" value={values.email ?? ''} />
					</Field>
					<Field label="Telefon" error={errors.phone}>
						<input name="phone" type="tel" autocomplete="tel" value={values.phone ?? ''} />
					</Field>
					<div class="form-wide">
						<Field label="Nachricht an den Vermieter (optional)" error={errors.message}>
							<textarea name="message" rows="2" maxlength="1000">{values.message ?? ''}</textarea>
						</Field>
					</div>
					<p class="muted small form-wide">
						Eine E-Mail-Adresse oder Telefonnummer genügt, damit der Vermieter Sie bei Änderungen
						erreicht.
					</p>
					<div class="form-actions form-wide">
						<button type="submit">Termin buchen</button>
					</div>
				</div>
			</form>
		{/if}

		<section class="notice">
			<h2>Datenschutzhinweis</h2>
			{#each data.notice as paragraph, index (index)}<p>{paragraph}</p>{/each}
		</section>
	{/if}
	<GuestFooter hosted={data.hosted} />
</div>

<style>
	.offer p {
		margin: 0.25rem 0;
	}
	.slots {
		border: 0;
		padding: 0;
		margin: 1.5rem 0;
	}
	.slots legend {
		font-weight: 600;
		font-size: 1.1rem;
		margin-bottom: 0.5rem;
	}
	.day {
		margin-bottom: 1rem;
	}
	.day-label {
		margin: 0 0 0.4rem;
		font-weight: 600;
	}
	.day-slots {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.slot {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.45rem 0.75rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		background: var(--color-surface);
		cursor: pointer;
		font-variant-numeric: tabular-nums;
	}
	.slot:has(input:checked) {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 1px var(--color-accent);
	}
	.slot.taken {
		cursor: not-allowed;
		color: var(--color-muted);
		text-decoration: line-through;
	}
	.slot.taken .small {
		text-decoration: none;
	}
	.error {
		color: var(--color-danger);
	}
	.notice p {
		font-size: 0.9rem;
	}
</style>
