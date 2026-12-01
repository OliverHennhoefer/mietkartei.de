// Renders single frames of the film as PNG for review, without encoding a video:
//   npm run frames -- 120 600 1300      (frames at 60 fps)
//   npm run frames                      (one frame from every scene)
// The images land in out/frames/. REMOTION_BROWSER_EXECUTABLE names a Chrome Headless Shell to use.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';

const root = path.resolve(import.meta.dirname, '..');
const requested = process.argv.slice(2).map(Number).filter((frame) => Number.isFinite(frame));
const frames = requested.length
	? requested
	: [150, 250, 420, 520, 700, 900, 1060, 1150, 1260, 1420, 1600, 1800, 2000, 2200, 2330, 2500, 2640, 2760, 2950, 3200];
const out = path.join(root, process.env.COMPOSITION ? `out/frames-${process.env.COMPOSITION}` : 'out/frames');
mkdirSync(out, { recursive: true });

const serveUrl = await bundle({ entryPoint: path.join(root, 'src/index.ts') });
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE || null;
const id = process.env.COMPOSITION || 'Einfuehrungsfilm';
const composition = await selectComposition({ serveUrl, id, browserExecutable });
for (const frame of frames) {
	const output = path.join(out, `${String(frame).padStart(4, '0')}.png`);
	await renderStill({ composition, serveUrl, frame, output, browserExecutable, scale: Number(process.env.SCALE) || 1 });
	console.log(path.relative(root, output));
}
