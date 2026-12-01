import React from 'react';
import { Img, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { ease, presence, progress } from '../lib/motion';
import { color, shadow } from '../theme';
import captured from '../screens.json';

// The app window of the feature film. It shows the real screens of the app (scripts/capture-
// screens.mjs) through a camera that pans and zooms between the elements a chapter talks about.
// Everything is measured in the app's CSS pixels; the camera turns them into pixels of the film.

export type Box = { x: number; y: number; width: number; height: number };
type Screen = { width: number; height: number; targets: Record<string, Box> };
const screens = captured.screens as Record<string, Screen>;
export type ScreenName = keyof typeof captured.screens;

export function screen(name: ScreenName): Screen {
	return screens[name];
}

/** The box of an element of a screen, as captured. */
export function target(name: ScreenName, key: string): Box {
	const box = screens[name].targets[key];
	if (!box) throw new Error(`${name} has no target ${key}.`);
	return box;
}

/** Boxes merged into the box around all of them. */
export function around(...boxes: Box[]): Box {
	const x = Math.min(...boxes.map((b) => b.x));
	const y = Math.min(...boxes.map((b) => b.y));
	const right = Math.max(...boxes.map((b) => b.x + b.width));
	const bottom = Math.max(...boxes.map((b) => b.y + b.height));
	return { x, y, width: right - x, height: bottom - y };
}

/** Where the window sits in the film and the size of its content area. */
export const WINDOW = { x: 716, y: 168, width: 1104, bar: 46 };
export const VIEW = { width: WINDOW.width, height: Math.round((WINDOW.width * 5) / 8) };

/** What the camera looks at: the left and top edge and the width of a region, in CSS pixels. */
export type Camera = { x: number; y: number; width: number };

function clampCamera(name: ScreenName, camera: Camera): Camera {
	const { width, height } = screens[name];
	const w = Math.min(camera.width, width);
	const h = (w * VIEW.height) / VIEW.width;
	return {
		width: w,
		x: Math.min(Math.max(camera.x, 0), width - w),
		y: Math.min(Math.max(camera.y, 0), Math.max(0, height - h))
	};
}

/** The whole width of a screen from its top, or from `y`. */
export function overview(name: ScreenName, y = 0): Camera {
	return clampCamera(name, { x: 0, y, width: screens[name].width });
}

/** A camera on a box with some room around it, at least `min` CSS pixels wide. */
export function focus(name: ScreenName, box: Box, { pad = 40, min = 720, top = false } = {}): Camera {
	const ratio = VIEW.width / VIEW.height;
	const width = Math.max(box.width + 2 * pad, (box.height + 2 * pad) * ratio, min);
	const height = width / ratio;
	return clampCamera(name, {
		width,
		x: box.x + box.width / 2 - width / 2,
		y: top ? box.y - pad : box.y + box.height / 2 - height / 2
	});
}

export type Shot = { at: number; screen: ScreenName; camera: Camera; move?: number };

/** The camera at a frame: each shot moves from the previous one over `move` frames (0 cuts). */
function cameraAt(frame: number, shots: Shot[]) {
	let current = shots[0];
	let camera = current.camera;
	for (let i = 1; i < shots.length; i++) {
		const shot = shots[i];
		if (frame < shot.at) break;
		const move = shot.move ?? 60;
		const t = move === 0 || shot.screen !== current.screen ? 1 : progress(frame, shot.at, move, ease.inOut);
		camera = {
			x: interpolate(t, [0, 1], [camera.x, shot.camera.x]),
			y: interpolate(t, [0, 1], [camera.y, shot.camera.y]),
			width: interpolate(t, [0, 1], [camera.width, shot.camera.width])
		};
		current = shot;
	}
	return { camera, screen: current.screen };
}

/** CSS pixels of a screen to pixels of the window's content area, for a camera. */
export function project(camera: Camera, x: number, y: number) {
	const k = VIEW.width / camera.width;
	return { x: (x - camera.x) * k, y: (y - camera.y) * k, k };
}

export type Spot = { at: number; until: number; screen: ScreenName; box: Box; marker?: boolean };
export type Click = { at: number; screen: ScreenName; point: { x: number; y: number } };
export type Pointer = { from: number; until: number; path: Click[] };

const URLS: Partial<Record<ScreenName, string>> = {
	aufgaben: '/aufgaben',
	fristen: '/fristen',
	objekt: '/objekte/lindenstrasse-12',
	zaehler: '/objekte/lindenstrasse-12/zaehler',
	vertrag: '/vertraege/eg-rechts',
	kaution: '/vertraege/eg-rechts/kaution',
	miethoehe: '/vertraege/eg-rechts/miethoehe',
	vermietung: '/vermietung/wohnung-14',
	bank: '/bank',
	'bank-zugeordnet': '/bank',
	regeln: '/bank/regeln',
	mietkonto: '/mietkonto',
	'mietkonto-rueckstaende': '/mietkonto?filter=rueckstaende',
	betriebskosten: '/betriebskosten',
	abrechnung: '/betriebskosten/abrechnungen/2024',
	portal: '/vertraege/eg-links/mieterportal',
	'portal-uebernommen': '/vertraege/eg-links/mieterportal',
	auswertung: '/auswertung',
	rendite: '/auswertung/rendite',
	steuer: '/objekte/lindenstrasse-12/steuer',
	dokumente: '/dokumente',
	zugaenge: '/einstellungen/zugaenge',
	ki: '/einstellungen/ki-assistenten',
	export: '/einstellungen/export'
};

/**
 * The window: a quiet frame with the address, the screens cross-fading where the app would
 * change page, highlights over the elements in question and the pointer that clicks.
 */
export const AppWindow: React.FC<{
	shots: Shot[];
	spots?: Spot[];
	pointer?: Pointer;
	enter?: number;
	children?: React.ReactNode;
}> = ({ shots, spots = [], pointer, enter = 0, children }) => {
	const frame = useCurrentFrame();
	const { camera, screen: active } = cameraAt(frame, shots);
	const rise = progress(frame, enter, 40);
	// Screens fade over each other in a few frames, like a page that loads.
	const switches = shots.filter((shot, i) => i === 0 || shot.screen !== shots[i - 1].screen);
	const layers = switches.map((shot, i) => {
		const next = switches[i + 1];
		const fadeIn = i === 0 ? 1 : progress(frame, shot.at, 10, ease.soft);
		const visible = frame >= shot.at || i === 0;
		const gone = next ? frame >= next.at + 10 : false;
		return { name: shot.screen, opacity: visible && !gone ? fadeIn : 0, key: `${shot.screen}-${shot.at}` };
	});
	const { k } = project(camera, 0, 0);
	return (
		<div
			style={{
				position: 'absolute',
				left: WINDOW.x,
				top: WINDOW.y,
				width: WINDOW.width,
				borderRadius: 16,
				overflow: 'hidden',
				background: color.paper,
				border: `1px solid ${color.line}`,
				boxShadow: shadow.lifted,
				opacity: rise,
				transform: `translateY(${(1 - rise) * 40}px)`
			}}
		>
			<div style={{ height: WINDOW.bar, display: 'flex', alignItems: 'center', gap: 16, padding: '0 18px', background: color.sidebar, borderBottom: `1px solid ${color.line}` }}>
				<div style={{ display: 'flex', gap: 8 }}>
					{[0, 1, 2].map((i) => (
						<span key={i} style={{ width: 11, height: 11, borderRadius: 6, background: color.navTile }} />
					))}
				</div>
				<div style={{ flex: 1, display: 'flex', justifyContent: 'center' }}>
					<div style={{ minWidth: 420, padding: '5px 16px', borderRadius: 8, background: color.paper, border: `1px solid ${color.line}`, fontSize: 15, color: color.muted, textAlign: 'center' }}>
						app.mietkartei.de{URLS[active] ?? ''}
					</div>
				</div>
				<div style={{ width: 49 }} />
			</div>
			<div style={{ position: 'relative', width: VIEW.width, height: VIEW.height, overflow: 'hidden', background: color.paper }}>
				{layers.map((layer) =>
					layer.opacity > 0 ? (
						<Img
							key={layer.key}
							src={staticFile(`screens/${layer.name}.webp`)}
							style={{
								position: 'absolute',
								left: 0,
								top: 0,
								width: screens[layer.name].width * k,
								height: screens[layer.name].height * k,
								transform: `translate(${-camera.x * k}px, ${-camera.y * k}px)`,
								transformOrigin: '0 0',
								opacity: layer.opacity
							}}
						/>
					) : null
				)}
				{spots.map((spot, i) =>
					spot.screen === active ? <Highlight key={i} spot={spot} camera={camera} frame={frame} /> : null
				)}
				{pointer ? <PointerView pointer={pointer} camera={camera} frame={frame} /> : null}
				{children}
			</div>
		</div>
	);
};

/**
 * A highlight: the rest of the screen pales and a thin frame closes around the element; for a
 * single figure the yellow block of the brand sweeps behind it instead.
 */
const Highlight: React.FC<{ spot: Spot; camera: Camera; frame: number }> = ({ spot, camera, frame }) => {
	const t = presence(frame, spot.at, 24, spot.until, 18);
	if (t <= 0) return null;
	const pad = 6;
	const a = project(camera, spot.box.x - pad, spot.box.y - pad);
	const width = (spot.box.width + 2 * pad) * a.k;
	const height = (spot.box.height + 2 * pad) * a.k;
	if (spot.marker) {
		const sweep = progress(frame, spot.at, 22, ease.inOut);
		return (
			<div
				style={{
					position: 'absolute',
					left: a.x,
					top: a.y,
					width: width * sweep,
					height,
					background: color.highlight,
					mixBlendMode: 'multiply',
					opacity: t
				}}
			/>
		);
	}
	const r = 10;
	return (
		<svg width={VIEW.width} height={VIEW.height} style={{ position: 'absolute', inset: 0, opacity: t }}>
			<path
				fillRule="evenodd"
				fill="rgba(255,255,255,0.68)"
				d={`M0 0H${VIEW.width}V${VIEW.height}H0Z M${a.x + r} ${a.y}h${width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${height - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(width - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(height - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}Z`}
			/>
			<rect x={a.x} y={a.y} width={width} height={height} rx={r} fill="none" stroke={color.ink} strokeWidth={2} />
		</svg>
	);
};

/** The pointer: it glides from click to click and presses where the app is clicked. */
const PointerView: React.FC<{ pointer: Pointer; camera: Camera; frame: number }> = ({ pointer, camera, frame }) => {
	const visible = presence(frame, pointer.from, 16, pointer.until, 16);
	if (visible <= 0) return null;
	const { path } = pointer;
	// Before the first click the pointer rests a little below and right of it.
	let x = path[0].point.x + 160;
	let y = path[0].point.y + 120;
	for (let i = 0; i < path.length; i++) {
		const travel = 40;
		const t = progress(frame, path[i].at - travel - 6, travel, ease.inOut);
		x = interpolate(t, [0, 1], [x, path[i].point.x]);
		y = interpolate(t, [0, 1], [y, path[i].point.y]);
	}
	const p = project(camera, x, y);
	const press = path.reduce((sum, click) => sum + presence(frame, click.at - 4, 4, click.at + 8, 8), 0);
	const ring = path.map((click) => progress(frame, click.at, 26, ease.out)).find((t) => t > 0 && t < 1) ?? 0;
	return (
		<div style={{ position: 'absolute', left: p.x, top: p.y, opacity: visible }}>
			{ring > 0 ? (
				<div
					style={{
						position: 'absolute',
						left: -28 * ring,
						top: -28 * ring,
						width: 56 * ring,
						height: 56 * ring,
						borderRadius: '50%',
						border: `2px solid ${color.ink}`,
						opacity: 1 - ring
					}}
				/>
			) : null}
			<svg width={30} height={36} viewBox="0 0 30 36" style={{ position: 'absolute', left: -3, top: -2, transform: `scale(${1 - 0.12 * press})`, transformOrigin: '3px 2px', filter: 'drop-shadow(0 2px 3px rgb(0 0 0 / 25%))' }}>
				<path d="M3 2 L3 28 L10 21.5 L14.5 32 L19 30 L14.6 19.8 L24 19.8 Z" fill={color.ink} stroke={color.paper} strokeWidth={2} strokeLinejoin="round" />
			</svg>
		</div>
	);
};

/** Centre of a target, where the pointer clicks it. */
export function centre(name: ScreenName, key: string) {
	const box = target(name, key);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
