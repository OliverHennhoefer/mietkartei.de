<script lang="ts">
	import { onMount } from 'svelte';
	import Field from '#lib/components/Field.svelte';
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import ConfirmButton from '#lib/components/ConfirmButton.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import SortHeader from '#lib/components/SortHeader.svelte';
	import { formatDateTime } from '#lib/dates.ts';
	import { userRoleLabels } from '#lib/labels.ts';
	import { byDate, byText, TableSort } from '#lib/table-sort.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const errors = $derived(form && 'errors' in form ? form.errors : undefined);
	const values = $derived(form && 'values' in form ? form.values : undefined);
	const refused = $derived(form && 'refused' in form ? form.refused : undefined);
	/** memberRoles of the schema, which a page may not import. */
	const memberRoles = ['manager', 'viewer'] as const;
	const userSort = new TableSort<PageProps['data']['users'][number]>({
		name: byText((user) => user.name),
		email: byText((user) => user.email),
		role: byText((user) => userRoleLabels[user.role])
	});
	const assistantRoles = [
		['help', 'Nur Hilfe'],
		['read', 'Leser'],
		['write', 'Verwalter']
	] as const;
	let assistantRole = $state<string | undefined>(undefined);
	const chosenAssistantRole = $derived(assistantRole ?? data.assistant?.role ?? 'help');
	const assistantConsentNeeded = $derived(
		!!data.assistant?.company &&
			chosenAssistantRole !== 'help' &&
			(chosenAssistantRole !== data.assistant.role || data.assistant.consentMissing)
	);
	let ready = $state(false);
	let keyProvider = $state<string | undefined>(undefined);
	const chosenKeyProvider = $derived(
		keyProvider ?? data.assistant?.ownKey?.provider ?? data.assistant?.providers[0]?.value ?? ''
	);
	const isCustomEndpoint = $derived(chosenKeyProvider === 'openai_compatible');
	onMount(() => {
		ready = true;
	});
	const invitationSort = new TableSort<PageProps['data']['invitations'][number]>({
		email: byText((invitation) => invitation.email),
		role: byText((invitation) => userRoleLabels[invitation.role]),
		expires: byDate((invitation) => invitation.expiresAt)
	});
</script>

<PageHeader title="Zugänge" />

{#if refused}
	<Alert tone="danger"><p>{refused}</p></Alert>
{:else if form && 'invited' in form}
	<Alert tone="success"><p>Die Einladung an {form.invited} ist unterwegs.</p></Alert>
{:else if form && 'revoked' in form}
	<Alert tone="success"><p>Die Einladung wurde zurückgezogen.</p></Alert>
{:else if form && 'roleChanged' in form}
	<Alert tone="success"><p>Die Rolle wurde geändert.</p></Alert>
{:else if form && 'removed' in form}
	<Alert tone="success"><p>Der Zugang wurde entfernt.</p></Alert>
{:else if form && 'assistantRoleChanged' in form}
	<Alert tone="success"><p>Die Rolle des Hilfe-Assistenten wurde geändert.</p></Alert>
{:else if form && 'assistantKeySaved' in form}
	<Alert tone="success"
		><p>
			Die Zugangsdaten wurden gespeichert. Ein API-Schlüssel wird nicht wieder angezeigt.
		</p></Alert
	>
{:else if form && 'assistantKeyDeleted' in form}
	<Alert tone="success"><p>Die hinterlegten Zugangsdaten wurden gelöscht.</p></Alert>
{/if}
{#if data.assistant?.consentMissing}
	<Alert tone="warning">
		<p>
			Der Hilfe-Assistent antwortet zurzeit nur aus der Dokumentation: Für {data.assistant.company}
			fehlt deine Zustimmung, dass er Daten des Kontos dorthin schickt. Bestätige seine Rolle unten erneut.
		</p>
	</Alert>
{/if}

<h2>Personen</h2>
<div class="table-wrap">
	<table class="table" aria-label="Zugänge">
		<thead>
			<tr>
				<SortHeader sort={userSort} key="name">Name</SortHeader>
				<SortHeader sort={userSort} key="email">E-Mail-Adresse</SortHeader>
				<SortHeader sort={userSort} key="role">Rolle</SortHeader>
				<th class="actions"><span class="visually-hidden">Aktionen</span></th>
			</tr>
		</thead>
		<tbody>
			{#each userSort.rows(data.users) as user (user.id)}
				<tr>
					<td>
						{user.name ?? '–'}
						{#if user.id === data.userId}<span class="muted">(du)</span>{/if}
					</td>
					<td>{user.email}</td>
					<td>
						{#if user.role === 'owner' || user.id === data.userId}
							{userRoleLabels[user.role]}
						{:else}
							<form method="POST" action="?/role" class="inline role" use:enhance>
								<input type="hidden" name="userId" value={user.id} />
								<select name="role" aria-label="Rolle von {user.name ?? user.email}">
									{#each memberRoles as role (role)}
										<option value={role} selected={role === user.role}
											>{userRoleLabels[role]}</option
										>
									{/each}
								</select>
								<button type="submit" class="secondary small">Ändern</button>
							</form>
						{/if}
					</td>
					<td class="actions">
						{#if user.id !== data.userId}
							<ConfirmButton
								action="?/remove"
								small
								label="Entfernen"
								message="Zugang von {user.name ??
									user.email} entfernen? Die Person kann sich dann nicht mehr anmelden."
							>
								<input type="hidden" name="userId" value={user.id} />
							</ConfirmButton>
						{/if}
					</td>
				</tr>
			{/each}
			{#if data.assistant?.available}
				<tr>
					<td>Hilfe-Assistent <span class="muted">(KI)</span></td>
					<td class="muted">{data.assistant.company ?? '–'}</td>
					<td>
						{#if data.assistant.company}
							<form
								method="POST"
								action="?/assistantRole"
								class="assistant-role"
								use:enhance={() => {
									return async ({ update }) => {
										await update();
										assistantRole = undefined;
									};
								}}
							>
								<span class="role">
									<select
										name="role"
										aria-label="Rolle des Hilfe-Assistenten"
										bind:value={() => chosenAssistantRole, (value) => (assistantRole = value)}
									>
										{#each assistantRoles as [value, label] (value)}
											<option {value}>{label}</option>
										{/each}
									</select>
									<button type="submit" class="secondary small">Ändern</button>
								</span>
								{#if assistantConsentNeeded}
									<label class="consent">
										<input type="checkbox" name="consent" required />
										<span>
											Ich bin einverstanden, dass der Assistent dafür Daten dieses Kontos, auch
											Namen, Verträge und Zahlungen von Mietern, an {data.assistant.company} schickt.
										</span>
									</label>
								{/if}
							</form>
						{:else}
							<span class="muted">Kein Anbieter eingerichtet</span>
						{/if}
					</td>
					<td class="actions"></td>
				</tr>
			{/if}
		</tbody>
	</table>
</div>
{#if data.assistant?.available}
	<p class="muted">
		Der Hilfe-Assistent unten rechts antwortet als <strong>Nur Hilfe</strong> aus der Dokumentation.
		Als <strong>Leser</strong> liest er die Daten des Kontos und beantwortet Fragen wie „Wer ist mit
		der Miete im Rückstand?“. Als <strong>Verwalter</strong> schlägt er außerdem Änderungen vor, die erst
		ausgeführt werden, wenn die fragende Person sie im Chat bestätigt. Für Personen mit Lesezugriff liest
		er höchstens. Jede Änderung steht im Protokoll unter der Person, die sie bestätigt hat.
	</p>
{/if}

{#if data.assistant?.ownKeys}
	<h2>Eigener Schlüssel oder Endpunkt für den Hilfe-Assistenten</h2>
	<p class="muted">
		Mit einem eigenen API-Schlüssel oder einem eigenen OpenAI-kompatiblen Endpunkt fragt der
		Assistent deinen Anbieter, und das Monatslimit entfällt. Die Kosten rechnet der Anbieter mit dir
		ab; die Fragen gehen dann an ihn. Zugangsdaten werden verschlüsselt gespeichert und nie wieder
		angezeigt.
	</p>
	{#if data.assistant.ownKey}
		<div class="card">
			<p>
				{data.assistant.providers.find((item) => item.value === data.assistant?.ownKey?.provider)
					?.label}{#if data.assistant.ownKey.provider === 'openai_compatible'}, Endpunkt:
					<code>{data.assistant.ownKey.hint}</code>{:else}, Schlüssel endet auf
					<code>…{data.assistant.ownKey.hint}</code>{/if}, hinterlegt am
				{formatDateTime(data.assistant.ownKey.createdAt)}.
			</p>
			<ConfirmButton
				action="?/deleteAssistantKey"
				small
				label={data.assistant.ownKey.provider === 'openai_compatible'
					? 'Zugangsdaten löschen'
					: 'Schlüssel löschen'}
				message="Hinterlegte Zugangsdaten löschen? Der Assistent nutzt dann wieder den Anbieter dieser Installation, falls es einen gibt."
			/>
		</div>
	{/if}
	<form method="POST" action="?/assistantKey" class="card" use:enhance>
		<Field label="Anbieter">
			<select
				name="provider"
				required
				bind:value={() => chosenKeyProvider, (value) => (keyProvider = value)}
			>
				{#each data.assistant.providers as provider (provider.value)}
					<option value={provider.value}>{provider.label}</option>
				{/each}
			</select>
		</Field>
		{#if isCustomEndpoint}
			<Field
				label="Basis-URL"
				hint={data.assistant.isHosted
					? 'Öffentliche HTTPS-Adresse, z. B. https://openrouter.ai/api/v1'
					: 'z. B. http://localhost:11434/v1 für Ollama oder https://openrouter.ai/api/v1'}
			>
				<input
					type="url"
					name="apiBase"
					autocomplete="off"
					maxlength="500"
					placeholder={data.assistant.isHosted
						? 'https://openrouter.ai/api/v1'
						: 'http://localhost:11434/v1'}
					required
				/>
			</Field>
		{/if}
		<Field
			label={isCustomEndpoint ? 'Modell' : 'Modell (optional)'}
			hint={isCustomEndpoint
				? 'Pflichtfeld für eigene Endpunkte, z. B. llama3.2-vision, qwen2.5vl oder mistral-small-latest'
				: 'Leer lassen für das Standardmodell des Anbieters.'}
		>
			<input
				type="text"
				name="model"
				autocomplete="off"
				maxlength="200"
				placeholder={isCustomEndpoint ? 'z. B. llama3.2-vision' : ''}
				required={isCustomEndpoint}
			/>
		</Field>
		<PasswordField
			label={data.assistant.ownKey
				? isCustomEndpoint
					? 'Neuer API-Schlüssel (optional)'
					: 'Neuer API-Schlüssel'
				: isCustomEndpoint
					? 'API-Schlüssel (optional)'
					: 'API-Schlüssel'}
			name="apiKey"
			subject="Schlüssel"
			autocomplete="off"
			maxlength={500}
			required={ready && !isCustomEndpoint}
		/>
		<div class="form-actions">
			<button type="submit">
				{#if isCustomEndpoint}
					{data.assistant.ownKey ? 'Verbindung ersetzen' : 'Verbindung speichern'}
				{:else}
					{data.assistant.ownKey ? 'Schlüssel ersetzen' : 'Schlüssel speichern'}
				{/if}
			</button>
		</div>
	</form>
{/if}

<h2>Einladungen</h2>
{#if data.invitations.length === 0}
	<p class="muted">Keine Einladungen.</p>
{:else}
	<div class="table-wrap">
		<table class="table" aria-label="Einladungen">
			<thead>
				<tr>
					<SortHeader sort={invitationSort} key="email">E-Mail-Adresse</SortHeader>
					<SortHeader sort={invitationSort} key="role">Rolle</SortHeader>
					<SortHeader sort={invitationSort} key="expires">Status</SortHeader>
					<th class="actions"><span class="visually-hidden">Aktionen</span></th>
				</tr>
			</thead>
			<tbody>
				{#each invitationSort.rows(data.invitations) as invitation (invitation.id)}
					<tr>
						<td>{invitation.email}</td>
						<td>{userRoleLabels[invitation.role]}</td>
						<td>
							{invitation.expired ? 'Abgelaufen am' : 'Gültig bis'}
							{formatDateTime(invitation.expiresAt)}
						</td>
						<td class="actions">
							<form method="POST" action="?/resend" class="inline" use:enhance>
								<input type="hidden" name="invitationId" value={invitation.id} />
								<button type="submit" class="secondary small">Erneut senden</button>
							</form>
							<form method="POST" action="?/revoke" class="inline" use:enhance>
								<input type="hidden" name="invitationId" value={invitation.id} />
								<button type="submit" class="secondary small">Zurückziehen</button>
							</form>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<h2>Einladen</h2>
<p class="muted">
	Die eingeladene Person bekommt eine E-Mail mit einem Link, der sieben Tage gilt. Mitverwalter
	bearbeiten alles außer Zugängen, Bankverbindungen, Abo und Export; mit Lesezugriff sieht die
	Person alles, ändert aber nichts. Ein Konto hat höchstens {data.maxMembers} Zugänge, offene Einladungen
	eingerechnet.
</p>
{#if data.freeSeats <= 0}
	<p>Alle Plätze sind belegt. Entferne einen Zugang oder ziehe eine Einladung zurück.</p>
{:else}
	<form method="POST" action="?/invite" class="card" use:enhance>
		<Field label="E-Mail-Adresse" error={errors?.email}>
			<input
				name="email"
				type="email"
				defaultValue={values?.email ?? ''}
				aria-invalid={errors?.email ? 'true' : undefined}
				required
			/>
		</Field>
		<Field label="Rolle">
			<select name="role">
				{#each memberRoles as role (role)}
					<option value={role} selected={role === (values?.role ?? 'manager')}
						>{userRoleLabels[role]}</option
					>
				{/each}
			</select>
		</Field>
		<div class="form-actions">
			<button type="submit">Einladen</button>
		</div>
	</form>
{/if}

{#if data.users.some((user) => user.id !== data.userId)}
	<h2>Konto übergeben</h2>
	<p class="muted">
		Die gewählte Person wird Vermieter des Kontos und verwaltet dann Zugänge, Bankverbindungen und
		Abo; du arbeitest als Mitverwalter weiter. Das Abo bleibt, wie es ist.
	</p>
	<form method="POST" action="?/transfer" class="card" use:enhance>
		<Field label="Neuer Vermieter">
			<select name="userId" required>
				{#each data.users.filter((user) => user.id !== data.userId) as user (user.id)}
					<option value={user.id}>{user.name ?? user.email}</option>
				{/each}
			</select>
		</Field>
		<PasswordField
			label="Dein Passwort"
			name="password"
			autocomplete="current-password"
			maxlength={200}
			required
		/>
		<div class="form-actions">
			<button type="submit" class="danger">Konto übergeben</button>
		</div>
	</form>
{/if}

<style>
	.inline {
		display: inline;
	}
	.inline + .inline {
		margin-left: 0.5rem;
	}
	.role {
		display: inline-flex;
		gap: 0.5rem;
		align-items: center;
	}
	.consent {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
		max-width: 28rem;
		margin-top: 0.5rem;
		font-size: var(--text-sm, 0.875rem);
	}
</style>
