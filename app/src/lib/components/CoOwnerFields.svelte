<script lang="ts">
	import type { FieldErrors } from '../forms/fields';
	import type { CoOwnerInput } from '../forms/ownership';
	import type { CoOwnerProfile } from '../server/ownership';
	import Field from './Field.svelte';

	let {
		profile,
		errors,
		values
	}: {
		profile?: CoOwnerProfile;
		errors?: FieldErrors<CoOwnerInput>;
		values?: Record<string, string>;
	} = $props();
</script>

{#if profile}<input type="hidden" name="id" value={profile.id} />{/if}
<Field label="Name" error={errors?.name}>
	<input
		name="name"
		defaultValue={values?.name ?? profile?.name ?? ''}
		aria-invalid={errors?.name ? 'true' : undefined}
		maxlength="120"
		required
	/>
</Field>
<Field label="IBAN (optional)" error={errors?.iban}>
	<input
		name="iban"
		autocomplete="off"
		defaultValue={values?.iban ?? profile?.iban ?? ''}
		aria-invalid={errors?.iban ? 'true' : undefined}
	/>
</Field>
<Field label="Steuernummer (optional)" error={errors?.taxNumber}>
	<input
		name="taxNumber"
		defaultValue={values?.taxNumber ?? profile?.taxNumber ?? ''}
		aria-invalid={errors?.taxNumber ? 'true' : undefined}
	/>
</Field>
<Field label="DATEV-Beraternummer (optional)" error={errors?.advisorNumber}>
	<input
		name="advisorNumber"
		inputmode="numeric"
		defaultValue={values?.advisorNumber ?? profile?.datevAdvisorNumber ?? ''}
		aria-invalid={errors?.advisorNumber ? 'true' : undefined}
	/>
</Field>
<Field label="DATEV-Mandantennummer (optional)" error={errors?.clientNumber}>
	<input
		name="clientNumber"
		inputmode="numeric"
		defaultValue={values?.clientNumber ?? profile?.datevClientNumber ?? ''}
		aria-invalid={errors?.clientNumber ? 'true' : undefined}
	/>
</Field>
