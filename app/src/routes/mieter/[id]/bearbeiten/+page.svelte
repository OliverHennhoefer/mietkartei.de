<script lang="ts">
	import { setContext } from 'svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import TenantForm from '#lib/components/TenantForm.svelte';
	import { personName } from '#lib/format.ts';
	import type { PageProps } from './$types';

	// The form's groups are this page's sections, right under its title.
	setContext('form-heading-level', 2);

	let { data, form }: PageProps = $props();
	const returnTo = $derived(form?.returnTo ?? data.returnTo);

	// The tenant's columns as form strings; a failed submit shows what was typed instead.
	const defaults = $derived<Record<string, string>>({
		salutation: data.tenant.salutation ?? '',
		companyName: data.tenant.companyName ?? '',
		firstName: data.tenant.firstName,
		lastName: data.tenant.lastName,
		birthDate: data.tenant.birthDate ?? '',
		email: data.tenant.email ?? '',
		phone: data.tenant.phone ?? '',
		separateAddress: returnTo ? 'on' : '',
		street: data.tenant.street ?? '',
		postalCode: data.tenant.postalCode ?? '',
		city: data.tenant.city ?? '',
		notes: data.tenant.notes ?? ''
	});
</script>

<PageHeader
	title="{personName(data.tenant)} bearbeiten"
	back={{ href: `/mieter/${data.tenant.id}`, label: personName(data.tenant) }}
/>

<TenantForm
	action="?/update"
	values={form?.values ?? defaults}
	errors={form?.errors ?? {}}
	submitLabel="Speichern"
	{returnTo}
	cancelHref={returnTo ?? `/mieter/${data.tenant.id}`}
	leaseAddress={data.leaseAddress}
/>
