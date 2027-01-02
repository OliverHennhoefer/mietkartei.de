<script lang="ts">
	import { instalmentReviewHref } from '#lib/arrears-summary.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Balance from '#lib/components/Balance.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Money from '#lib/components/Money.svelte';
	import PreviewLink from '#lib/components/PreviewLink.svelte';
	import RecipientSpelling from '#lib/components/RecipientSpelling.svelte';
	import { formatDate } from '#lib/dates.ts';
	import { balanceLabel, periodLabel } from '#lib/domain/statement.ts';
	import { formatNumber, pluralize } from '#lib/format.ts';
	import { terminatedByLabels } from '#lib/labels.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const lease = $derived(data.lease);
	const base = $derived(`/vertraege/${lease.id}`);
	const out = $derived(data.moveOut);
	const next = $derived(data.next);
	const deposit = $derived(data.deposit);
	const canEdit = $derived(
		(data.role === 'owner' || data.role === 'manager') && data.notice?.tone !== 'danger'
	);
	const missing = $derived(data.meters.filter((meter) => !meter.reading).length);
	const estimated = $derived(data.meters.filter((meter) => meter.reading?.estimated).length);
</script>

<h2>Mieterwechsel zum {formatDate(data.end)}</h2>
{#if !data.landlordComplete}
	<Alert tone="warning">
		<p>
			Bitte ergänze Name und Anschrift des Vermieters unter <a href="/einstellungen"
				>Einstellungen → Profil</a
			>, damit die Bescheinigungen vollständig ausgefüllt werden.
		</p>
	</Alert>
{/if}
<ul class="card steps" aria-label="Mieterwechsel">
	<li>
		<div>
			<h3>Vertragsende <Badge tone="success">Erfasst</Badge></h3>
			<p>
				{#if lease.terminatedAt && lease.terminatedBy}
					Kündigung {terminatedByLabels[lease.terminatedBy]}, eingegangen am {formatDate(
						lease.terminatedAt
					)}.
				{/if}
				Letzter Miettag ist der {formatDate(data.end)}.
			</p>
		</div>
		<div class="links">
			<a href={base}>Vertrag ansehen</a>
			<PreviewLink
				href="{base}/bescheinigungen/kuendigung"
				title="{lease.terminatedBy
					? 'Kündigungsbestätigung'
					: 'Bestätigung des Vertragsendes'} zum {formatDate(data.end)}"
			>
				<Icon name="file" size={14} />
				{lease.terminatedBy ? 'Kündigungsbestätigung' : 'Bestätigung des Vertragsendes'}
			</PreviewLink>
			{#if lease.kind === 'residential'}
				<PreviewLink
					href="{base}/bescheinigungen/wohnungsgeber?art=auszug"
					title="Auszugsbestätigung (freiwillig)"
				>
					<Icon name="file" size={14} /> Auszugsbestätigung
				</PreviewLink>
			{/if}
		</div>
	</li>
	<li>
		<div>
			<h3>
				Neuvermietung
				{#if next}<Badge tone="success">Folgevertrag</Badge>
				{:else if data.lettingId && !lease.roomId}<Badge>Läuft</Badge>
				{:else if lease.property.archivedAt}<Badge>Objekt archiviert</Badge>
				{:else}<Badge>Kein Folgevertrag</Badge>{/if}
			</h3>
			{#if next}
				<p>
					Neuer Mietbeginn am {formatDate(next.startDate)} · {next.vacantDays
						? pluralize(next.vacantDays, 'Tag', 'Tage') + ' Leerstand'
						: 'ohne Leerstand'}.
				</p>
			{:else if !lease.property.archivedAt}
				<p>{lease.unit.name} ist ab {formatDate(data.freeFrom)} frei.</p>
			{/if}
		</div>
		{#if next}
			<a href="/vertraege/{next.id}">Folgevertrag ansehen</a>
		{:else if data.lettingId && !lease.roomId}
			<a href="/vermietung/{data.lettingId}">Neuvermietung fortsetzen</a>
		{:else if !lease.property.archivedAt}
			<div class="links">
				{#if !lease.roomId}<a href="/vermietung/neu?unitId={lease.unitId}">Neuvermietung anlegen</a
					>{/if}
				<a
					href="/vertraege/neu?unitId={lease.unitId}&beginn={data.freeFrom}{lease.roomId
						? '&roomId=' + lease.roomId
						: ''}">Direkt zum neuen Mietvertrag</a
				>
			</div>
		{/if}
	</li>
	<li>
		<div>
			<h3>
				Auszug {#if out?.conflicts.length}<Badge tone="warning">Protokoll prüfen</Badge
					>{:else if out}<Badge tone="success">Protokoll erfasst</Badge>{:else}<Badge>Offen</Badge
					>{/if}
			</h3>
			{#if out}
				<p>
					Übergabe am {formatDate(out.date)} · {pluralize(out.keys, 'Schlüssel', 'Schlüssel')} · {pluralize(
						out.photos,
						'Foto',
						'Fotos'
					)}
				</p>
				{#if out.conflicts.length}
					<p>Abweichende Zählerstände im Protokoll für {out.conflicts.join(', ')}.</p>
				{/if}
				{#if out.damage.length}
					<p class="damage">
						Mängel in {out.damage.join(', ')}.
						{#if deposit && !deposit.settledOn && !deposit.balanced}Prüfe sie vor der
							Kautionsabrechnung.{/if}
					</p>
				{/if}
			{:else}
				<p>
					Halte Räume, Schlüssel und Zählerstände fest. Fotos kannst du nach dem Speichern ergänzen.
				</p>
			{/if}
		</div>
		{#if out}
			<div class="links">
				<a href="{base}/uebergabe#auszug">Auszugsprotokoll ansehen</a>
				<a href="{base}/uebergabe?foto=auszug">Foto hinzufügen</a>
			</div>
		{:else}
			<a href="{base}/uebergabe?protokoll=auszug#auszug">Auszugsprotokoll anlegen</a>
		{/if}
	</li>
	{#if data.meters.length}
		<li>
			<div>
				<h3>
					Zwischenablesung
					{#if missing}<Badge tone="warning">{missing} offen</Badge>
					{:else if estimated}<Badge tone="warning">Schätzung prüfen</Badge>
					{:else}<Badge tone="success">Vollständig</Badge>{/if}
				</h3>
				<p>
					Für die Abrechnung zählt die zeitlich nächste Ablesung bis zu drei Tage vor oder nach dem
					Stichtag.
				</p>
				<ul class="meters">
					{#each data.meters as meter (meter.id)}
						{@const href = `/objekte/${meter.propertyId}/zaehler?unit=${meter.unitId}&meter=${meter.id}`}
						<li>
							<a
								href="{href}&{meter.reading
									? `bearbeiten=${meter.reading.id}`
									: `datum=${data.end}#ablesung`}"
							>
								{meter.label}{meter.location ? ' · ' + meter.location : ''}
							</a>
							{#if meter.reading}
								{formatNumber(meter.reading.value, 6)}
								{meter.unit} am {formatDate(meter.reading.readAt)}
								{#if meter.reading.estimated}<Badge tone="warning">Geschätzt</Badge>{/if}
							{:else}
								<span class="muted">Stand fehlt</span>
							{/if}
							<span class="muted">Stichtag {formatDate(meter.date)}</span>
						</li>
					{/each}
				</ul>
			</div>
		</li>
	{/if}
	{#if next}
		<li>
			<div>
				<h3>
					Einzug {#if next.conflicts.length}<Badge tone="warning">Protokoll prüfen</Badge
						>{:else if next.moveIn}<Badge tone="success">Protokoll erfasst</Badge>{:else}<Badge
							>Offen</Badge
						>{/if}
				</h3>
				<p>
					{next.moveIn
						? 'Übergabe am ' + formatDate(next.moveIn)
						: 'Das Einzugsprotokoll gehört zum Folgevertrag.'}
				</p>
				{#if next.conflicts.length}
					<p>Abweichende Zählerstände im Protokoll für {next.conflicts.join(', ')}.</p>
				{/if}
			</div>
			<a href="/vertraege/{next.id}/uebergabe{next.moveIn ? '' : '?protokoll=einzug'}#einzug">
				Einzugsprotokoll {next.moveIn ? 'ansehen' : 'anlegen'}
			</a>
		</li>
	{/if}
</ul>

<h2>Schlussabrechnung</h2>
<ul class="card steps" aria-label="Schlussabrechnung">
	<li>
		<div>
			<h3>
				Mietkonto
				{#if data.instalmentReview}<Badge tone="warning">Prüfen</Badge>{/if}
			</h3>
			<p>
				Aktueller Saldo
				<Balance cents={data.balance} overdue={false} provisional={data.instalmentReview} label />
			</p>
			{#if data.instalmentReview}
				<p>
					Ratenvereinbarung prüfen: Der Mietrückstand ist vorläufig. Bis zur Klärung lässt sich die
					Kaution nicht abrechnen.
				</p>
			{/if}
		</div>
		{#if data.instalmentReview}
			<a href={instalmentReviewHref(lease.id)}>Ratenvereinbarung prüfen</a>
		{:else}
			<a href="{base}/mietkonto">Buchungen prüfen</a>
		{/if}
	</li>
	{#if deposit}
		<li>
			<div>
				<h3>
					Kaution
					{#if deposit.balanced || (deposit.settledOn && deposit.held === 0)}
						<Badge tone="success">{deposit.settledOn ? 'Abgerechnet' : 'Ausgeglichen'}</Badge>
					{:else if data.end > data.today}<Badge>Ab Vertragsende</Badge>
					{:else}<Badge tone="warning">Prüfen</Badge>{/if}
				</h3>
				{#if deposit.settledOn}
					<p>
						Abgerechnet am {formatDate(deposit.settledOn)} · Auszahlung <Money
							cents={deposit.payout ?? 0}
						/>
					</p>
				{/if}
				{#if deposit.held !== 0}
					<p>
						Kautionssaldo <Money cents={deposit.held} /> · Richtwert für die Prüfung {formatDate(
							deposit.reviewBy
						)}
					</p>
				{:else if !deposit.settledOn && !deposit.balanced}
					<p>
						Vereinbart sind <Money cents={lease.securityDeposit} />. Es ist kein Eingang gebucht.
					</p>
				{/if}
			</div>
			<a
				href="{base}/kaution{data.end <= data.today && (deposit.held > 0 || deposit.settledOn)
					? '#abrechnung'
					: ''}"
			>
				{deposit.settledOn
					? 'Abrechnung ansehen'
					: deposit.held > 0 && data.end <= data.today
						? 'Kaution abrechnen'
						: 'Kaution ansehen'}
			</a>
		</li>
	{/if}
	{#each data.statements as item (item.propertyId)}
		{const { latest: statement, recipient } = $derived(item)}
		<li>
			<div>
				<h3>
					Betriebskosten {periodLabel(item.period.start, item.period.end)}
					{#if statement?.status === 'draft'}<Badge
							>{statement.version > 1 ? 'Korrekturentwurf' : 'Entwurf'}</Badge
						>
					{:else if statement?.deliveredOn}<Badge tone="success">Zugestellt</Badge>
					{:else if statement && statement.balance === null}<Badge tone="warning"
							>Vertrag fehlt</Badge
						>
					{:else if statement}<Badge tone="warning">Zustellung offen</Badge>
					{:else if item.period.end > data.today}<Badge>Zeitraum läuft</Badge>
					{:else}<Badge>Offen</Badge>{/if}
				</h3>
				{#if data.statements.length > 1}<p>{item.units.join(', ')}</p>{/if}
				{#if statement && statement.balance !== null}
					<p>
						{balanceLabel(statement.balance)}
						<Money cents={Math.abs(statement.balance)} />
						{#if statement.deliveredOn}
							· Zustellung am {formatDate(statement.deliveredOn)}{/if}
					</p>
				{/if}
				{#if item.deadline}
					<p class:late={item.deadline < data.today}>Zustellung bis {formatDate(item.deadline)}</p>
				{/if}
				{#if recipient?.tenantId}
					<p class="recipient">
						<strong>Brief nach dem Auszug</strong> · <RecipientSpelling lines={recipient.lines} />
					</p>
					{#if recipient.reviewReason}
						<p>
							<Badge tone="warning">Postanschrift prüfen</Badge>
							{#if recipient.reviewReason === 'incomplete'}
								Die Postanschrift ist unvollständig.
							{:else if recipient.reviewReason === 'same'}
								Die Postanschrift entspricht der Objektadresse.
							{:else}
								Ohne eigene Postanschrift steht die Objektadresse im Brief.
							{/if}
							Kläre mit den Mietern, wohin die Abrechnung gehen soll.
						</p>
					{/if}
					{#if canEdit}
						<p>
							<a
								href="/mieter/{recipient.tenantId}/bearbeiten?return={base}/mieterwechsel#anschrift"
								>Postanschrift von {recipient.tenantName} bearbeiten</a
							>
							· Änderungen gelten sofort für weitere Schreiben.
						</p>
					{/if}
				{:else if recipient}
					<p>
						<Badge tone="warning">Empfänger fehlt</Badge>
						{#if canEdit}
							<a href="{base}/bearbeiten">Vertragsparteien prüfen</a>
						{/if}
					</p>
				{/if}
			</div>
			{#if statement}
				<a href="/betriebskosten/abrechnungen/{statement.id}"
					>{statement.status === 'draft' ? 'Entwurf prüfen' : 'Abrechnung öffnen'}</a
				>
			{:else if item.period.end > data.today}
				<a href="/betriebskosten/belege?property={item.propertyId}&year=">Belege prüfen</a>
			{:else}
				<a
					href="/betriebskosten?objekt={item.propertyId}&von={item.period.start}&bis={item.period
						.end}&neu">Entwurf erstellen</a
				>
			{/if}
		</li>
	{:else}
		<li>
			Für diesen Vertrag sind keine Betriebskosten- oder Heizkostenvorauszahlungen vereinbart.
		</li>
	{/each}
</ul>

<style>
	.steps,
	.meters {
		list-style: none;
		padding: 0;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.steps > li,
	.meters li,
	h3 {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
	}
	.steps > li {
		justify-content: space-between;
		padding: 1.1rem 1.35rem;
	}
	.steps > li + li {
		border-top: 1px solid var(--color-border);
	}
	h3 {
		margin: 0;
		letter-spacing: -0.015em;
	}
	p,
	.meters {
		font-size: var(--text-sm);
		margin: 0.35rem 0 0;
	}
	p {
		color: var(--color-muted);
	}
	.damage,
	.recipient,
	.steps > li p a {
		color: var(--color-text);
	}
	.late {
		color: var(--color-danger);
	}
	.meters li {
		padding: 0.25rem 0;
	}
	.links {
		display: grid;
		gap: 0.5rem;
		justify-items: end;
	}
	.steps > li > a,
	.links {
		font-size: var(--text-sm);
		font-weight: 500;
	}
	@media (max-width: 40rem) {
		.steps > li {
			padding: 1rem;
			align-items: start;
			flex-direction: column;
		}
		.links {
			justify-items: start;
		}
	}
</style>
