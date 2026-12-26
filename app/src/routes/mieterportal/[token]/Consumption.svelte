<script lang="ts">
	import { formatDate } from '#lib/dates.ts';
	import { formatNumber } from '#lib/format.ts';
	import type { PortalView } from '#lib/server/tenant-portal.ts';

	let { meters }: { meters: PortalView['consumption'] } = $props();
</script>

<h2>Ihr Verbrauch</h2>
<p class="muted small">
	Die Übersicht zeigt die letzten Ablesungen während Ihrer Mietzeit. Gemeldete Stände erscheinen
	hier, sobald der Vermieter sie übernommen hat.
</p>
<ul class="card">
	{#each meters as meter (meter.id)}
		{@const recent = meter.intervals[0]}
		<li>
			<div class="row">
				<strong>{meter.label}</strong>
				{#if recent && recent.amount !== null}
					<strong
						>{formatNumber(recent.amount, 3)}
						{meter.unit}{recent.estimated ? ' (geschätzt)' : ''}</strong
					>
				{/if}
			</div>
			{#if recent}
				<div class="muted small">
					{formatDate(recent.start.readAt)} – {formatDate(recent.end.readAt)}
				</div>
				{#if recent.amount === null}
					<p>Der Zählerstand ist gesunken. Bitte lassen Sie die Werte vom Vermieter prüfen.</p>
				{/if}
				<details>
					<summary>Zählerstände und Verlauf</summary>
					{#each meter.intervals as interval (interval.end.readAt)}
						<div class="row interval">
							<div>
								{formatDate(interval.start.readAt)} – {formatDate(interval.end.readAt)}
								<div class="muted small">
									{formatNumber(interval.start.value, 3)}{interval.start.estimated
										? ' (geschätzt)'
										: ''}
									→ {formatNumber(interval.end.value, 3)}
									{meter.unit}{interval.end.estimated ? ' (geschätzt)' : ''}
								</div>
							</div>
							<span
								>{interval.amount === null
									? 'Werte prüfen'
									: `${formatNumber(interval.amount, 3)} ${meter.unit}${interval.estimated ? ' (geschätzt)' : ''}`}</span
							>
						</div>
					{/each}
				</details>
			{:else}
				<div class="muted small">
					Stand am {formatDate(meter.latest.readAt)} · {formatNumber(meter.latest.value, 3)}
					{meter.unit}{meter.latest.estimated ? ' (geschätzt)' : ''}
				</div>
				<div>Der Verbrauch erscheint nach der nächsten Ablesung.</div>
			{/if}
		</li>
	{/each}
</ul>

<style>
	ul {
		list-style: none;
		padding-block: 0.25rem;
	}
	li {
		padding: 0.75rem 0;
		overflow-wrap: anywhere;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0.25rem 1rem;
		font-variant-numeric: tabular-nums;
	}
	li + li,
	.interval {
		border-top: 1px solid var(--color-border);
	}
	.interval {
		padding: 0.5rem 0;
	}
	summary {
		cursor: pointer;
		padding-block: 0.5rem;
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
</style>
