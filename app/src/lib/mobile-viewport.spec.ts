import { afterEach, describe, expect, it, vi } from 'vitest';
import { mobileViewport } from './mobile-viewport';

function setup() {
	const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
	const media = Object.assign(new EventTarget(), { matches: true });
	const styles = new Map<string, string>();
	const style = {
		setProperty: (key: string, value: string) => styles.set(key, value),
		removeProperty: (key: string) => styles.delete(key)
	};
	const field = { matches: () => true, scrollIntoView: vi.fn() };
	vi.stubGlobal('window', { innerHeight: viewport.height, visualViewport: viewport });
	vi.stubGlobal('matchMedia', () => media);
	vi.stubGlobal('document', { documentElement: { style }, activeElement: field });
	return { viewport, media, styles, field };
}

describe('mobileViewport', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('leaves sizing to CSS when the visual viewport is unavailable', () => {
		vi.stubGlobal('window', { visualViewport: null });
		expect(mobileViewport()).toBeUndefined();
	});

	it('reveals the focused field on resize and lets the user scroll to the actions', () => {
		const { viewport, field, styles } = setup();
		const destroy = mobileViewport();
		expect(styles.size).toBe(0);
		viewport.height = 360;
		viewport.dispatchEvent(new Event('resize'));
		expect(styles.get('--visible-height')).toBe('360px');
		expect(field.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });

		viewport.offsetTop = 90;
		viewport.dispatchEvent(new Event('scroll'));
		expect(styles.get('--visible-top')).toBe('90px');
		expect(field.scrollIntoView).toHaveBeenCalledTimes(1);
		destroy?.();
		viewport.dispatchEvent(new Event('resize'));
		expect(styles.size).toBe(0);
		expect(field.scrollIntoView).toHaveBeenCalledTimes(1);
	});

	it('clears the mobile offsets on desktop, during pinch zoom and when the keyboard closes', () => {
		const { viewport, media, styles, field } = setup();
		viewport.height = 400;
		const destroy = mobileViewport();
		expect(styles.size).toBe(2);
		media.matches = false;
		media.dispatchEvent(new Event('change'));
		expect(styles.size).toBe(0);
		media.matches = true;
		media.dispatchEvent(new Event('change'));
		expect(styles.size).toBe(2);
		viewport.scale = 2;
		viewport.dispatchEvent(new Event('resize'));
		expect(styles.size).toBe(0);
		expect(field.scrollIntoView).not.toHaveBeenCalled();

		viewport.scale = 1;
		viewport.dispatchEvent(new Event('resize'));
		expect(styles.size).toBe(2);
		viewport.height = window.innerHeight;
		viewport.dispatchEvent(new Event('resize'));
		expect(styles.size).toBe(0);
		destroy?.();
	});
});
