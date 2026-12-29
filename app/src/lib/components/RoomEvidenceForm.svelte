<script lang="ts">
	import {
		evidenceIndices,
		evidenceLabels,
		type RoomReview,
		type EvidenceMethod
	} from '#lib/domain/room-evidence.ts';
	import { formatDate } from '#lib/dates.ts';
	import { formatCents, formatCentsPlain } from '#lib/money.ts';
	let {
		review,
		previous,
		draft,
		submitted
	}: {
		review: RoomReview;
		previous: string | null;
		draft: boolean;
		submitted?: Record<string, string>;
	} = $props();
	// svelte-ignore state_referenced_locally
	const submittedMethod = review.methods.find((m) => m === submitted?.method);
	// svelte-ignore state_referenced_locally
	let method = $state<EvidenceMethod>(submittedMethod ?? review.proof?.method ?? 'external');
	const indices = $derived(evidenceIndices(review, method));
	const totals = $derived(method === 'days' || method === 'degree_days');
	function value(position: number, rowIndex: number) {
		if (submitted && submittedMethod === method && 'value-' + rowIndex in submitted)
			return submitted['value-' + rowIndex];
		const supplied =
			review.proof?.method === method
				? review.proof.values[position]
				: method === 'external'
					? review.prescribed?.[position]
					: undefined;
		if (supplied === undefined) return '';
		return method === 'readings' ? String(supplied).replace('.', ',') : formatCentsPlain(supplied);
	}
</script>

<details class="card" open={!review.proof || Boolean(submitted)}>
	<summary
		>{review.label} · {formatCents(review.amount)} · {review.proof
			? 'Nachweis erfasst'
			: 'Nachweis fehlt'}</summary
	>
	{#if draft}
		<form method="POST" action="?/roomEvidence">
			<input type="hidden" name="previous" value={previous ?? ''} />
			<input type="hidden" name="key" value={review.key} />
			<input type="hidden" name="basis" value={review.basis} />
			<label
				>Berechnungsgrundlage<select name="method" bind:value={method}
					>{#each review.methods as m (m)}<option value={m}>{evidenceLabels[m]}</option
						>{/each}</select
				></label
			>
			{#if method === 'external'}
				<p>
					Übernimm die Einzelbeträge nach dem CO₂-Abzug. Erfasse auch den Anteil für Leerstand. Bei
					Beträgen je Mietvertrag auf dem Beleg ist deren Verteilung maßgeblich.
				</p>
			{:else if method === 'readings'}
				<p>
					Erfasse für jeden Zeitraum den Verbrauch aus den Zimmerablesungen in derselben Einheit.
					Bei einem Wechsel verwende die Zwischenablesung. Ein Wohnungszähler allein genügt dafür
					nicht.
				</p>
			{:else if totals}
				<p>
					Erfasse den nachgewiesenen Gesamtbetrag je Zimmer. Die Aufteilung auf Zeiträume folgt dem
					ausgewählten Verfahren. Für verbrauchsabhängige Kosten ist eine Ersatzaufteilung nur unter
					den Voraussetzungen von § 9b Abs. 3 HeizkostenV zulässig. Dokumentiere den Grund.
				</p>
			{:else if method === 'exception'}
				<p>
					Prüfe, welche Ausnahme für diese Kosten gilt. Mit dem Speichern bestätigst du die
					Anwendung der hinterlegten Zimmerverteilung für diesen Fall.
				</p>
			{:else}
				<p>Die Grundkosten folgen der hinterlegten Umlagefläche und den Nutzungszeiträumen.</p>
			{/if}
			{#key method}
				{#each indices as i, j (i)}
					<label
						>{review.rows[i].roomName}
						{#if !totals}
							· {formatDate(review.rows[i].start)} – {formatDate(review.rows[i].end)}{review.rows[i]
								.leaseId
								? ''
								: ' · Leerstand'}{/if}
						{method === 'readings' ? ' · Verbrauch' : ' · Betrag in €'}
						<input
							inputmode="decimal"
							required
							name="value-{i}"
							value={value(j, i)}
							readonly={method === 'external' && !!review.prescribed}
						/>
					</label>
				{/each}
			{/key}
			<label
				>Nachweis und Begründung, bei Nutzerwechsel auch Vorgehen nach § 9b HeizkostenV
				<textarea
					name="note"
					required
					maxlength="1000"
					rows="3"
					value={submitted?.note ?? review.proof?.note ?? ''}></textarea></label
			>
			<button type="submit">Nachweis speichern</button>
		</form>
	{:else if review.proof}
		<p>{evidenceLabels[review.proof.method]} · {review.proof.note}</p>
	{/if}
</details>

<style>
	form {
		display: grid;
		gap: 1rem;
		margin-block: 1rem;
	}
	label {
		display: grid;
		gap: 0.3rem;
	}
	input,
	select,
	textarea {
		max-width: 100%;
		min-width: 0;
	}
	button {
		justify-self: start;
	}
</style>
