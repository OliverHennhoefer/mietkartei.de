<script lang="ts">
	// The property select of the filters above an Auswertung page; submits its form on change.
	let {
		propertyId,
		propertyOptions
	}: { propertyId: string | null; propertyOptions: { id: string; name: string }[] } = $props();
</script>

<label class="inline">
	Objekt
	<select name="objekt" onchange={(event) => event.currentTarget.form?.requestSubmit()}>
		<option value="" selected={!propertyId}>alle Objekte</option>
		{#each propertyOptions as property (property.id)}
			<option value={property.id} selected={propertyId === property.id}>
				{property.name}
			</option>
		{/each}
	</select>
</label>
