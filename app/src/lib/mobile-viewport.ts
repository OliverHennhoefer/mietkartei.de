// Some browsers resize only the visual viewport for the on-screen keyboard,
// even with interactive-widget=resizes-content. Keep fixed panels inside it.
export function mobileViewport() {
	const viewport = window.visualViewport;
	if (!viewport) return;
	const root = document.documentElement;
	const mobile = matchMedia('(max-width: 40rem), (width < 60rem) and (pointer: coarse)');

	function clear() {
		root.style.removeProperty('--visible-height');
		root.style.removeProperty('--visible-top');
	}

	function update(event?: Event) {
		// Leave pinch zoom and scrolling a magnified page to the browser.
		if (!mobile.matches || !viewport || viewport.scale !== 1) {
			clear();
			return;
		}
		if (viewport.height < window.innerHeight) {
			root.style.setProperty('--visible-height', `${viewport.height}px`);
			root.style.setProperty('--visible-top', `${viewport.offsetTop}px`);
		} else clear();

		// When the keyboard opens, the previously visible field can end up
		// below it. Don't pull the user back when they scroll on to the buttons.
		const field = document.activeElement;
		if (event?.type === 'resize' && field?.matches('input, textarea, select, [contenteditable]')) {
			field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
	}

	update();
	viewport.addEventListener('resize', update);
	viewport.addEventListener('scroll', update);
	mobile.addEventListener('change', update);
	return () => {
		viewport.removeEventListener('resize', update);
		viewport.removeEventListener('scroll', update);
		mobile.removeEventListener('change', update);
		clear();
	};
}
