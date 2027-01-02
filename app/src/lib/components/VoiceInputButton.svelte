<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';

	// Progressive-enhancement voice dictation helper (Web Speech API, de-DE). Completely hidden
	// during SSR, without JavaScript, or in browsers that do not implement SpeechRecognition.
	let {
		onTranscript,
		targetId,
		label = 'Diktieren',
		ariaLabel = 'Text diktieren',
		compact = false
	}: {
		onTranscript: (text: string) => void;
		/** Optional element id to restore focus to after dictation finishes. */
		targetId?: string;
		label?: string;
		ariaLabel?: string;
		compact?: boolean;
	} = $props();

	type RecognitionResultEvent = {
		resultIndex?: number;
		results: ArrayLike<{
			[index: number]: { transcript?: string } | undefined;
			isFinal?: boolean;
		}>;
	};
	type RecognitionErrorEvent = {
		error?: string;
	};
	type RecognitionInstance = {
		lang: string;
		continuous: boolean;
		interimResults: boolean;
		onresult: ((event: RecognitionResultEvent) => void) | null;
		onerror: ((event: RecognitionErrorEvent) => void) | null;
		onend: (() => void) | null;
		start: () => void;
		stop: () => void;
		abort: () => void;
	};
	type RecognitionConstructor = new () => RecognitionInstance;

	let supported = $state(false);
	let listening = $state(false);
	let errorText = $state('');
	let recognition: RecognitionInstance | null = null;
	let receivedResult = false;

	const privacyHint = `${ariaLabel} (Sprachverarbeitung ggf. durch den Browser-Anbieter)`;

	function getConstructor(): RecognitionConstructor | undefined {
		const win = window as Window & {
			SpeechRecognition?: RecognitionConstructor;
			webkitSpeechRecognition?: RecognitionConstructor;
		};
		return win.SpeechRecognition ?? win.webkitSpeechRecognition;
	}

	function mapRecognitionError(code: string | undefined): string | null {
		switch (code) {
			case 'aborted':
				return null;
			case 'not-allowed':
			case 'service-not-allowed':
				return 'Mikrofonzugriff verweigert.';
			case 'audio-capture':
				return 'Kein Mikrofon gefunden.';
			case 'no-speech':
				return 'Keine Sprache erkannt.';
			case 'network':
				return 'Netzwerkfehler bei der Spracheingabe.';
			default:
				return 'Spracheingabe nicht möglich.';
		}
	}

	$effect(() => {
		supported = typeof window !== 'undefined' && Boolean(getConstructor());
		return () => {
			recognition?.abort();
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
		receivedResult = false;
		instance.lang = 'de-DE';
		instance.continuous = false;
		instance.interimResults = false;
		instance.onresult = (event) => {
			const parts: string[] = [];
			const startIndex = event.resultIndex ?? 0;
			for (let i = startIndex; i < event.results.length; i += 1) {
				const result = event.results[i];
				if (!result?.isFinal) continue;
				const transcript = result[0]?.transcript?.trim();
				if (transcript) parts.push(transcript);
			}
			const combined = parts.join(' ').trim();
			if (combined) {
				receivedResult = true;
				onTranscript(combined);
			}
		};
		instance.onerror = (event) => {
			const message = mapRecognitionError(event?.error);
			if (message) errorText = message;
			listening = false;
		};
		instance.onend = () => {
			listening = false;
			recognition = null;
			if (receivedResult && targetId) {
				document.getElementById(targetId)?.focus();
			}
			receivedResult = false;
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
			class={['secondary', 'small', 'voice-button', { active: listening, compact }]}
			aria-pressed={listening}
			aria-label={ariaLabel}
			title={errorText || privacyHint}
			onclick={toggle}
		>
			<Icon name="mic" size={14} />
			{#if !compact}
				<span>{listening ? 'Stopp' : label}</span>
			{/if}
		</button>
		{#if errorText}
			<span class={['voice-error', 'small', { compact }]} role="status" aria-live="polite">
				{errorText}
			</span>
		{/if}
	</span>
{/if}

<style>
	.voice-wrap {
		display: inline-flex;
		flex-wrap: wrap;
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
	.voice-error {
		color: var(--color-danger);
	}
	.voice-error.compact {
		max-width: 11rem;
		font-size: var(--text-xs);
	}
</style>
