<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Badge from '#lib/components/Badge.svelte';
	import Field from '#lib/components/Field.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PasswordField from '#lib/components/PasswordField.svelte';
	import { MIN_PASSWORD_LENGTH } from '#lib/validation.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// Each form reads only the answer addressed to it; `form.form` names the one that answered.
	const profile = $derived(form?.form === 'profile' ? form : undefined);
	const profileErrors = $derived(profile && 'errors' in profile ? profile.errors : undefined);
	const profileValues = $derived(profile && 'values' in profile ? profile.values : undefined);
	const password = $derived(form?.form === 'password' ? form : undefined);
	const passwordErrors = $derived(password && 'errors' in password ? password.errors : undefined);
	const landlord = $derived(form?.form === 'landlord' ? form : undefined);
	const landlordErrors = $derived(landlord && 'errors' in landlord ? landlord.errors : undefined);
	const landlordValues = $derived(
		landlord?.values ?? {
			landlordName: data.landlord.landlordName ?? '',
			street: data.landlord.street ?? '',
			postalCode: data.landlord.postalCode ?? '',
			city: data.landlord.city ?? ''
		}
	);
	const createSender = $derived(form?.form === 'createSender' ? form : undefined);
	const createSenderErrors = $derived(
		createSender && 'errors' in createSender ? createSender.errors : undefined
	);
	const createSenderValues = $derived(
		createSender && 'values' in createSender ? createSender.values : undefined
	);
	const updateSender = $derived(form?.form === 'updateSender' ? form : undefined);
	const defaultSender = $derived(form?.form === 'defaultSender' ? form : undefined);
	const deleteSender = $derived(form?.form === 'deleteSender' ? form : undefined);
	const extraSenders = $derived(data.senderProfiles.filter((sender) => !sender.isDefault));
	const defaultSenderKey = $derived(
		data.senderProfiles.find((sender) => sender.isDefault)?.id ?? 'none'
	);

	function senderAddressSummary(sender: {
		street: string | null;
		postalCode: string | null;
		city: string | null;
	}): string {
		const place = [sender.postalCode, sender.city].filter(Boolean).join(' ');
		return [sender.street, place].filter(Boolean).join(', ');
	}

	function senderIncomplete(sender: {
		landlordName: string | null;
		street: string | null;
		postalCode: string | null;
		city: string | null;
	}): boolean {
		return !(sender.landlordName?.trim() && sender.street && sender.postalCode && sender.city);
	}
</script>

<PageHeader title="Profil" />

<div class="stack">
	<section>
		<h2>Name und E-Mail-Adresse</h2>
		{#if profile && 'saved' in profile}
			<Alert tone="success">
				<p>Dein Profil wurde gespeichert.</p>
				{#if profile.pendingEmail}
					<p>
						Wir haben dir einen Link an {profile.pendingEmail} geschickt. Erst wenn du ihn öffnest, gilt
						die neue E-Mail-Adresse; bis dahin meldest du dich mit der bisherigen an.
					</p>
				{/if}
			</Alert>
		{/if}
		<form method="POST" action="?/profile" class="card" use:enhance>
			<Field label="Name" error={profileErrors?.name}>
				<input
					name="name"
					defaultValue={profileValues?.name ?? data.user.name ?? ''}
					autocomplete="name"
					aria-invalid={profileErrors?.name ? 'true' : undefined}
				/>
			</Field>
			<Field label="E-Mail-Adresse" error={profileErrors?.email}>
				<input
					name="email"
					type="email"
					defaultValue={profileValues?.email ?? data.user.email}
					autocomplete="username"
					aria-invalid={profileErrors?.email ? 'true' : undefined}
					required
				/>
			</Field>
			<PasswordField
				label="Aktuelles Passwort (nur zum Ändern der E-Mail-Adresse)"
				error={profileErrors?.currentPassword}
				name="currentPassword"
				autocomplete="current-password"
				aria-invalid={profileErrors?.currentPassword ? 'true' : undefined}
			/>
			<div class="form-actions">
				<button type="submit">Profil speichern</button>
			</div>
		</form>
	</section>

	<section>
		<h2>Passwort ändern</h2>
		{#if password && 'saved' in password}
			<Alert tone="success">
				<p>Dein Passwort wurde geändert. Auf anderen Geräten bist du jetzt abgemeldet.</p>
			</Alert>
		{/if}
		<form method="POST" action="?/password" class="card" use:enhance>
			<!-- The account the new password belongs to, for password managers. -->
			<input
				type="email"
				value={data.user.email}
				autocomplete="username"
				hidden
				readonly
				tabindex="-1"
			/>
			<PasswordField
				label="Aktuelles Passwort"
				error={passwordErrors?.currentPassword}
				name="currentPassword"
				autocomplete="current-password"
				aria-invalid={passwordErrors?.currentPassword ? 'true' : undefined}
				required
			/>
			<PasswordField
				label="Neues Passwort"
				note={`Mindestens ${MIN_PASSWORD_LENGTH} Zeichen.`}
				error={passwordErrors?.password}
				name="password"
				autocomplete="new-password"
				minlength={MIN_PASSWORD_LENGTH}
				aria-invalid={passwordErrors?.password ? 'true' : undefined}
				required
			/>
			<PasswordField
				label="Neues Passwort wiederholen"
				error={passwordErrors?.passwordConfirm}
				name="passwordConfirm"
				autocomplete="new-password"
				aria-invalid={passwordErrors?.passwordConfirm ? 'true' : undefined}
				required
			/>
			<div class="form-actions">
				<button type="submit">Passwort ändern</button>
			</div>
		</form>
	</section>

	<section id="absender" class="stack">
		<div>
			<h2>Vermieter (Absender)</h2>
			<p class="muted">
				Briefe und Betriebskostenabrechnungen drucken diesen Standard-Absender. Bleibt er leer,
				steht dort der Name deines Kontos. Einzelne Objekte können optional einen anderen Absender
				aus den weiteren Absendern verwenden. Das Mietkonto für Überweisungen wählst du beim Objekt
				oder Mietvertrag.
			</p>
		</div>
		{#if landlord && 'saved' in landlord}
			<Alert tone="success"><p>Der Absender wurde gespeichert.</p></Alert>
		{/if}
		{#if defaultSender && 'saved' in defaultSender}
			<Alert tone="success"><p>Der Standard-Absender wurde geändert.</p></Alert>
		{/if}
		{#if deleteSender && 'deleted' in deleteSender}
			<Alert tone="success"><p>Der Absender wurde gelöscht.</p></Alert>
		{/if}
		{#key defaultSenderKey}
			<form method="POST" action="?/landlord" class="card" use:enhance>
				<Field label="Name des Vermieters" error={landlordErrors?.landlordName}>
					<input
						name="landlordName"
						defaultValue={landlordValues.landlordName ?? ''}
						aria-invalid={landlordErrors?.landlordName ? 'true' : undefined}
					/>
				</Field>
				<Field label="Straße und Hausnummer" error={landlordErrors?.street}>
					<input
						name="street"
						defaultValue={landlordValues.street ?? ''}
						aria-invalid={landlordErrors?.street ? 'true' : undefined}
					/>
				</Field>
				<Field label="Postleitzahl" error={landlordErrors?.postalCode}>
					<input
						name="postalCode"
						defaultValue={landlordValues.postalCode ?? ''}
						inputmode="numeric"
						aria-invalid={landlordErrors?.postalCode ? 'true' : undefined}
					/>
				</Field>
				<Field label="Ort" error={landlordErrors?.city}>
					<input
						name="city"
						defaultValue={landlordValues.city ?? ''}
						aria-invalid={landlordErrors?.city ? 'true' : undefined}
					/>
				</Field>
				<div class="form-actions">
					<button type="submit">Absender speichern</button>
				</div>
			</form>
		{/key}

		<div class="stack">
			<h3>Weitere Absender</h3>
			{#if createSender && 'saved' in createSender}
				<Alert tone="success"><p>Der weitere Absender wurde angelegt.</p></Alert>
			{/if}
			{#each extraSenders as sender (sender.id)}
				{const address = $derived(senderAddressSummary(sender))}
				{const errors = $derived(
					updateSender &&
						'id' in updateSender &&
						updateSender.id === sender.id &&
						'errors' in updateSender
						? updateSender.errors
						: undefined
				)}
				{const values = $derived(
					updateSender &&
						'id' in updateSender &&
						updateSender.id === sender.id &&
						'values' in updateSender
						? updateSender.values
						: undefined
				)}
				{const savedHere = $derived(
					updateSender &&
						'id' in updateSender &&
						updateSender.id === sender.id &&
						'saved' in updateSender
				)}
				{const deleteError = $derived(
					deleteSender &&
						'id' in deleteSender &&
						deleteSender.id === sender.id &&
						'error' in deleteSender
						? deleteSender.error
						: undefined
				)}
				<details class="card" open={Boolean(errors || savedHere || deleteError)}>
					<summary>
						<strong>{sender.landlordName?.trim() || 'Ohne Namen'}</strong>{#if address}<span
								class="muted"
							>
								· {address}</span
							>{/if}
						<span class="muted">
							· {sender.propertyCount === 1 ? '1 Objekt' : `${sender.propertyCount} Objekte`}
						</span>
						{#if senderIncomplete(sender)}
							<Badge tone="warning">Adresse unvollständig</Badge>
						{/if}
					</summary>
					<div class="stack">
						{#if savedHere}
							<Alert tone="success"><p>Der Absender wurde gespeichert.</p></Alert>
						{/if}
						{#if deleteError}
							<Alert tone="danger"><p>{deleteError}</p></Alert>
						{/if}
						<form method="POST" action="?/updateSender" class="stack" {@attach enhance()}>
							<input type="hidden" name="id" value={sender.id} />
							<Field label="Name des Vermieters" error={errors?.landlordName}>
								<input
									name="landlordName"
									defaultValue={values?.landlordName ?? sender.landlordName ?? ''}
									aria-invalid={errors?.landlordName ? 'true' : undefined}
									required
								/>
							</Field>
							<Field label="Straße und Hausnummer" error={errors?.street}>
								<input
									name="street"
									defaultValue={values?.street ?? sender.street ?? ''}
									aria-invalid={errors?.street ? 'true' : undefined}
								/>
							</Field>
							<Field label="Postleitzahl" error={errors?.postalCode}>
								<input
									name="postalCode"
									defaultValue={values?.postalCode ?? sender.postalCode ?? ''}
									inputmode="numeric"
									aria-invalid={errors?.postalCode ? 'true' : undefined}
								/>
							</Field>
							<Field label="Ort" error={errors?.city}>
								<input
									name="city"
									defaultValue={values?.city ?? sender.city ?? ''}
									aria-invalid={errors?.city ? 'true' : undefined}
								/>
							</Field>
							<div class="form-actions">
								<button type="submit">Absender speichern</button>
							</div>
						</form>
						<div class="form-actions">
							<form method="POST" action="?/defaultSender" {@attach enhance()}>
								<input type="hidden" name="id" value={sender.id} />
								<button type="submit" class="secondary">Als Standard festlegen</button>
							</form>
							<form method="POST" action="?/deleteSender" {@attach enhance()}>
								<input type="hidden" name="id" value={sender.id} />
								<button type="submit" class="danger">Löschen</button>
							</form>
						</div>
						{#if sender.propertyCount > 0}
							<p class="muted small">
								Dieser Absender ist noch
								{sender.propertyCount === 1 ? '1 Objekt' : `${sender.propertyCount} Objekten`} zugeordnet
								und kann erst nach Aufhebung der Zuordnung gelöscht werden.
							</p>
						{/if}
					</div>
				</details>
			{/each}

			<details class="card" open={Boolean(createSenderErrors)}>
				<summary>Weiteren Absender anlegen</summary>
				<form method="POST" action="?/createSender" class="stack" {@attach enhance()}>
					<Field label="Name des Vermieters" error={createSenderErrors?.landlordName}>
						<input
							name="landlordName"
							defaultValue={createSenderValues?.landlordName ?? ''}
							aria-invalid={createSenderErrors?.landlordName ? 'true' : undefined}
							required
						/>
					</Field>
					<Field label="Straße und Hausnummer" error={createSenderErrors?.street}>
						<input
							name="street"
							defaultValue={createSenderValues?.street ?? ''}
							aria-invalid={createSenderErrors?.street ? 'true' : undefined}
						/>
					</Field>
					<Field label="Postleitzahl" error={createSenderErrors?.postalCode}>
						<input
							name="postalCode"
							defaultValue={createSenderValues?.postalCode ?? ''}
							inputmode="numeric"
							aria-invalid={createSenderErrors?.postalCode ? 'true' : undefined}
						/>
					</Field>
					<Field label="Ort" error={createSenderErrors?.city}>
						<input
							name="city"
							defaultValue={createSenderValues?.city ?? ''}
							aria-invalid={createSenderErrors?.city ? 'true' : undefined}
						/>
					</Field>
					<div class="form-actions">
						<button type="submit">Absender anlegen</button>
					</div>
				</form>
			</details>
		</div>
	</section>
</div>
