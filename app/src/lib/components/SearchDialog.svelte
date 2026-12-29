<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { flushSync, tick } from 'svelte';
	import Icon from './Icon.svelte';
	import PortfolioSearch from './PortfolioSearch.svelte';

	let { onopen }: { onopen: () => void } = $props();
	const id = $props.id();
	let dialog: HTMLDialogElement;
	let active = $state(false);

	// Opening a native dialog remembers the focused control for Escape and traps
	// Tab inside. Unmounting the form discards names and aborts in-flight searches.
	export function open(event: MouseEvent | KeyboardEvent) {
		if (event.defaultPrevented || event.shiftKey || event.altKey) return;
		if (event instanceof MouseEvent && (event.button !== 0 || event.ctrlKey || event.metaKey))
			return;
		if (document.querySelector('dialog:modal')) return;
		event.preventDefault();
		onopen();
		active = true;
		dialog.showModal();
		void tick().then(() => dialog.querySelector('input')?.focus());
	}

	function close() {
		if (!dialog.open) return;
		dialog.close();
		// The native close event is queued and can arrive after the next shortcut.
		// Destroy this form now, even if the dialog reopens in the same turn.
		flushSync(() => (active = false));
	}

	afterNavigate(close);
</script>

<svelte:window
	onkeydown={(event) => {
		if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')
			open(event);
		if (dialog.open && event.key === 'Escape') {
			// A search input would otherwise clear its value on the first Escape.
			event.preventDefault();
			close();
		}
	}}
/>

<dialog
	bind:this={dialog}
	class="form-dialog mobile-fullscreen"
	aria-labelledby={id}
	oncancel={(event) => {
		event.preventDefault();
		close();
	}}
	onclick={(event) => event.target === dialog && close()}
>
	<div class="dialog-head">
		<h2 {id}>Bestand durchsuchen</h2>
		<button type="button" class="icon-button" aria-label="Suche schließen" onclick={close}>
			<Icon name="close" size={20} />
		</button>
	</div>
	{#if active}<PortfolioSearch />{/if}
</dialog>

<style>
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	@media (min-width: 60rem), (width > 40rem) and (pointer: fine) {
		dialog[open] {
			width: min(38rem, calc(100vw - 2rem));
			margin-top: min(12dvh, 6rem);
			max-height: min(76dvh, 44rem);
		}
	}
</style>
