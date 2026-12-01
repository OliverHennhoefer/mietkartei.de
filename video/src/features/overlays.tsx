import React from 'react';
import { Img, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { Mark } from '../components/Brand';
import { ease, presence, progress } from '../lib/motion';
import { color, shadow } from '../theme';
import { screen, VIEW } from './stage';

/** A white veil that lets the screen recede behind something laid on top of it. */
const Veil: React.FC<{ t: number }> = ({ t }) => (
	<div style={{ position: 'absolute', inset: 0, background: 'rgba(250,250,250,0.82)', opacity: t }} />
);

/**
 * The tenant's PDF, rendered from the statement the chapter shows: the first page with the
 * calculation and the Prüfprotokoll at its end, laid on the window like two printed sheets.
 */
export const PdfPages: React.FC<{ at: number }> = ({ at }) => {
	const frame = useCurrentFrame();
	const veil = progress(frame, at, 30);
	const height = VIEW.height - 70;
	const width = (height * 1654) / 2339;
	return (
		<>
			<Veil t={veil} />
			{[
				['pdf-seite-1', -1],
				['pdf-pruefprotokoll', 1]
			].map(([name, side], i) => {
				const t = progress(frame, at + 10 + i * 30, 50);
				const x = VIEW.width / 2 + (side as number) * (width / 2 + 14) - width / 2;
				return (
					<div
						key={name as string}
						style={{
							position: 'absolute',
							left: x,
							top: 35,
							width,
							height,
							background: color.paper,
							border: `1px solid ${color.line}`,
							boxShadow: shadow.raised,
							opacity: t,
							transform: `translateY(${(1 - t) * 160}px) rotate(${(1 - t) * (side as number) * 3}deg)`
						}}
					>
						<Img src={staticFile(`screens/${name}.webp`)} style={{ width: '100%', height: '100%' }} />
					</div>
				);
			})}
		</>
	);
};

/** The tenant's page on a phone, scrolled from the statements to the forms. */
export const Phone: React.FC<{ at: number; until: number; scroll: { at: number; y: number }[] }> = ({ at, until, scroll }) => {
	const frame = useCurrentFrame();
	const t = presence(frame, at, 40, until, 30);
	if (t <= 0) return null;
	const page = screen('portal-mieter');
	const width = 318;
	const k = width / page.width;
	const height = 844 * k;
	let y = scroll[0].y;
	for (const step of scroll.slice(1)) {
		y = interpolate(progress(frame, step.at, 60, ease.inOut), [0, 1], [y, step.y]);
	}
	y = Math.min(y, page.height - 844);
	const bezel = 12;
	return (
		<div
			style={{
				position: 'absolute',
				left: 1440,
				top: 236,
				width: width + 2 * bezel,
				height: height + 2 * bezel,
				padding: bezel,
				borderRadius: 52,
				background: color.ink,
				boxShadow: shadow.lifted,
				opacity: Math.min(1, t * 1.5),
				transform: `translateY(${(1 - t) * 120}px)`
			}}
		>
			<div style={{ position: 'relative', width, height, borderRadius: 40, overflow: 'hidden', background: color.paper }}>
				<Img
					src={staticFile('screens/portal-mieter.webp')}
					style={{ position: 'absolute', left: 0, top: -y * k, width, height: page.height * k }}
				/>
			</div>
		</div>
	);
};

const QUESTION = 'Wer ist mit der Miete im Rückstand?';
// From the Mietkonto of the demo data on the day of the capture (src/screens.json).
const ANSWER =
	'Ein Mietvertrag: Lena Berger, Wohnung 1. OG in der Lindenstraße 12. Offen sind 3.630,00 € seit Oktober 2026, davon 2.420,00 € fällig. Die Frist aus der Mahnung vom 13.11. ist abgelaufen.';

/** A question to an assistant and its answer from the same data. Drawn neutrally, not as either app. */
export const ChatCard: React.FC<{ at: number }> = ({ at }) => {
	const frame = useCurrentFrame();
	const card = progress(frame, at, 36);
	const ask = progress(frame, at + 16, 28);
	const tool = progress(frame, at + 56, 20);
	const typed = Math.round(progress(frame, at + 80, 150, (x) => x) * ANSWER.length);
	return (
		<>
			<Veil t={card} />
			<div
				style={{
					position: 'absolute',
					left: 110,
					top: 80,
					width: VIEW.width - 220,
					padding: 36,
					background: color.subtle,
					border: `1px solid ${color.line}`,
					borderRadius: 18,
					boxShadow: shadow.lifted,
					display: 'flex',
					flexDirection: 'column',
					gap: 22,
					opacity: card,
					transform: `translateY(${(1 - card) * 40}px)`
				}}
			>
				<div
					style={{
						alignSelf: 'flex-end',
						padding: '14px 20px',
						background: color.paper,
						border: `1px solid ${color.line}`,
						borderRadius: 16,
						fontSize: 24,
						opacity: ask,
						transform: `translateY(${(1 - ask) * 16}px)`
					}}
				>
					{QUESTION}
				</div>
				<div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 17, color: color.muted, opacity: tool }}>
					<Mark size={20} fill={color.muted} />
					mietkartei · Mietkonto gelesen
				</div>
				<div style={{ fontSize: 25, lineHeight: 1.5, minHeight: 150, letterSpacing: '-0.01em' }}>
					{ANSWER.slice(0, typed)}
					{typed > 0 && typed < ANSWER.length ? (
						<span style={{ display: 'inline-block', width: 3, height: 26, background: color.ink, verticalAlign: -4, marginLeft: 2 }} />
					) : null}
				</div>
			</div>
		</>
	);
};
