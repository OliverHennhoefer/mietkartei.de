import { loadFont } from '@remotion/fonts';
import { staticFile } from 'remotion';

// Geist, the brand font (assets/brand/fonts/geist, SIL OFL), copied by scripts/sync-assets.mjs.
export const fontsLoaded = loadFont({
	family: 'Geist',
	url: staticFile('fonts/Geist.woff2'),
	weight: '100 900',
	format: 'woff2'
});
