<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';

	// Progressive-enhancement voice dictation helper (Web Speech API, de-DE). Completely hidden
	// during SSR, without JavaScript, or in browsers that do not implement SpeechRecognition.
	let {
		onTranscript,
		label = 'Diktieren',
		ariaLabel = 'Text diktieren',
		compact = false
	}: {
		onTranscript: (text: string) => void;
		label?: string;
		ariaLabel?: string;
		compact?: boolean;
	} = $props();

	type RecognitionResultEvent = {
		results: ArrayLike<{
			[index: number]: { transcript?: string } | undefined;
			isFinal?: boolean;
		}>;
	};
	type RecognitionInstance = {
		lang: string;
		continuous: boolean;
		interimResults: boolean;
		onresult: ((event: RecognitionResultEvent) => void) | null;
		onerror: (() => void) | null;
		onend: (() => void) | null;
		start: () => void;
		stop: () => void;
	};
	type RecognitionConstructor = new () => RecognitionInstance;

	let supported = $state(false);
	let listening = $state(false);
	let errorText = $state('');
	let recognition: RecognitionInstance | null = null;

	function getConstructor(): RecognitionConstructor | undefined {
		const win = window as Window & {
			SpeechRecognition?: RecognitionConstructor;
			webkitSpeechRecognition?: RecognitionConstructor;
		};
		return win.SpeechRecognition ?? win.webkitSpeechRecognition;
	}

	$effect(() => {
		supported = typeof window !== 'undefined' && Boolean(getConstructor());
		return () => {
			recognition?.stop();
			recognition = null;
		};
	});

	function toggle() {
		errorText = '';
		if (listening) {
			recognition?.stop();
			return;
		}
		const Ctor = getConstructor();
		if (!Ctor) return;
		const instance = new Ctor();
		instance.lang = 'de-DE';
		instance.continuous = false;
		instance.interimResults = false;
		instance.onresult = (event) => {
			const parts: string[] = [];
			for (let i = 0; i < event.results.length; i += 1) {
				const transcript = event.results[i]?.[0]?.transcript?.trim();
				if (transcript) parts.push(transcript);
			}
			const combined = parts.join(' ').trim();
			if (combined) onTranscript(combined);
		};
		instance.onerror = () => {
			errorText = 'Spracheingabe nicht möglich.';
			listening = false;
		};
		instance.onend = () => {
			listening = false;
			recognition = null;
		};
		recognition = instance;
		listening = true;
		try {
			instance.start();
		} catch {
			listening = false;
			recognition = null;
			errorText = 'Spracheingabe nicht möglich.';
		}
	}
</script>

{#if supported}
	<span class="voice-wrap">
		<button
			type="button"
			class="secondary small voice-button"
			class:active={listening}
			class:compact
			aria-pressed={listening}
			aria-label={listening ? 'Diktat stoppen' : ariaLabel}
			title={errorText || (listening ? 'Diktat stoppen' : ariaLabel)}
			onclick={toggle}
		>
			<Icon name="mic" size={14} />
			{#if !compact}
				<span>{listening ? 'Stopp' : label}</span>
			{/if}
		</button>
		{#if errorText && !compact}
			<span class="muted small" role="status">{errorText}</span>
		{/if}
	</span>
{/if}

<style>
	.voice-wrap {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		flex-shrink: 0;
	}
	.voice-button {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		white-space: nowrap;
	}
	.voice-button.compact {
		padding-inline: 0.5rem;
	}
	.voice-button.active {
		border-color: var(--color-danger);
		color: var(--color-danger);
	}
</style>
