<script lang="ts">
	import { linkValue, type TaskFormErrors } from '../forms/tasks';
	import { taskCategoryLabels } from '../labels';
	import type { TaskCategory } from '../server/db/schema';
	import { repeatOptions } from '../task-templates';
	import Field from './Field.svelte';

	// The fields of the task form, shared by the list page (create) and the task page (edit).
	// `values` are the re-rendered form values after a failed submit, else the task's own.
	let {
		values,
		errors,
		templateKey,
		legacyCalibration = false,
		properties,
		leases,
		serviceProviders
	}: {
		values: Record<string, string>;
		errors?: TaskFormErrors;
		templateKey?: string;
		legacyCalibration?: boolean;
		properties: { id: string; name: string }[];
		leases: { id: string; label: string; active: boolean }[];
		serviceProviders: { id: string; name: string }[];
	} = $props();

	// From the label table: a component must not import the server schema.
	const taskCategories = Object.keys(taskCategoryLabels) as TaskCategory[];
	const calibrationHintId = $props.id();
	const showCalibrationHint = $derived(templateKey === 'eichfrist' || legacyCalibration);
</script>

<!-- Only remount the fields a template fills. The date, link and provider belong to this task. -->
{#key templateKey}
	<Field label="Aufgabe" error={errors?.title}>
		<input
			name="title"
			defaultValue={values.title ?? ''}
			placeholder="z. B. Rauchmelder prüfen"
			aria-invalid={errors?.title ? 'true' : undefined}
			required
		/>
	</Field>
	<Field label="Art" error={errors?.category}>
		<select name="category" aria-invalid={errors?.category ? 'true' : undefined}>
			{#each taskCategories as category (category)}
				<option value={category} selected={(values.category || 'other') === category}>
					{taskCategoryLabels[category]}
				</option>
			{/each}
		</select>
	</Field>
{/key}
<Field label="Fällig am (optional)" error={errors?.dueDate}>
	<input
		type="date"
		name="dueDate"
		defaultValue={values.dueDate ?? ''}
		aria-describedby={showCalibrationHint ? calibrationHintId : undefined}
		aria-invalid={errors?.dueDate ? 'true' : undefined}
	/>
</Field>
{#key templateKey}
	<Field
		label="Wiederholen"
		hint="Erledigt, kommt die Aufgabe nach dieser Zeit ab dem Fälligkeitsdatum wieder."
		error={errors?.repeatMonths}
	>
		<select name="repeatMonths" aria-invalid={errors?.repeatMonths ? 'true' : undefined}>
			<option value="" selected={!values.repeatMonths}>nicht</option>
			{#each repeatOptions as option (option.months)}
				<option
					value={String(option.months)}
					selected={values.repeatMonths === String(option.months)}
				>
					{option.label}
				</option>
			{/each}
		</select>
	</Field>
{/key}
{#if showCalibrationHint}
	<p id={calibrationHintId} class="small form-wide">
		{#if legacyCalibration}
			<strong>Die alte Vorlage nannte 5 Jahre für Warmwasser und Wärme.</strong>
			Prüfe Fälligkeit, Wiederholung und Notiz.
		{/if}
		Für Kaltwasser-, Warmwasser- und Wärmezähler gelten in der Regel 6 Jahre bis zum Kalenderjahresende
		(<a href="https://www.gesetze-im-internet.de/messev/__34.html" target="_blank" rel="noreferrer"
			>§ 34 MessEV</a
		>,
		<a
			href="https://www.gesetze-im-internet.de/messev/anlage_7.html"
			target="_blank"
			rel="noreferrer">Anlage 7 Nr. 5.5.1, 5.5.2 und 7.1</a
		>). Prüfe die Kennzeichnung und die Unterlagen zum Zähler oder frage den Messdienst. Das
		Einbaudatum allein reicht nicht aus. Wähle einen Termin vor Fristablauf.
	</p>
{/if}
<Field label="Gehört zu (optional)" error={errors?.link}>
	<select name="link" aria-invalid={errors?.link ? 'true' : undefined}>
		<option value="" selected={!values.link}>–</option>
		{#if properties.length > 0}
			<optgroup label="Objekte">
				{#each properties as property (property.id)}
					<option
						value={linkValue('property', property.id)}
						selected={values.link === linkValue('property', property.id)}
					>
						{property.name}
					</option>
				{/each}
			</optgroup>
		{/if}
		{#if leases.length > 0}
			<optgroup label="Mietverträge">
				{#each leases as lease (lease.id)}
					<option
						value={linkValue('lease', lease.id)}
						selected={values.link === linkValue('lease', lease.id)}
					>
						{lease.label}{lease.active ? '' : ' (beendet)'}
					</option>
				{/each}
			</optgroup>
		{/if}
	</select>
</Field>
<Field
	label="Dienstleister"
	hint="Angelegt werden Dienstleister unter Bestand → Dienstleister."
	error={errors?.serviceProviderId}
>
	<select name="serviceProviderId" aria-invalid={errors?.serviceProviderId ? 'true' : undefined}>
		<option value="" selected={!values.serviceProviderId}>Unbekannt</option>
		{#each serviceProviders as serviceProvider (serviceProvider.id)}
			<option value={serviceProvider.id} selected={values.serviceProviderId === serviceProvider.id}>
				{serviceProvider.name}
			</option>
		{/each}
	</select>
</Field>
{#key templateKey}
	<Field label="Notiz (optional)" error={errors?.note}>
		<textarea name="note" aria-invalid={errors?.note ? 'true' : undefined}
			>{values.note ?? ''}</textarea
		>
	</Field>
{/key}
