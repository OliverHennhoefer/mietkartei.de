import React from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame } from 'remotion';
import { AXIS, ease, progress } from '../lib/motion';
import { VIDEO } from '../theme';

export type Move = { frames: number } | null;

/**
 * A scene on the film's one long register: it arrives along the entry axis of the mark (from the
 * upper right, like the entries sliding into the fold) and leaves the same way towards the lower
 * left, so consecutive scenes read as cards of one Kartei passing the camera.
 */
export const Shot: React.FC<{
	from: number;
	duration: number;
	enter?: Move;
	exit?: Move;
	distance?: number;
	children: React.ReactNode;
	name?: string;
}> = ({ from, duration, enter = null, exit = null, distance = 1700, children, name }) => (
	<Sequence from={from} durationInFrames={duration} name={name}>
		<Travel duration={duration} enter={enter} exit={exit} distance={distance}>
			{children}
		</Travel>
	</Sequence>
);

const Travel: React.FC<{ duration: number; enter: Move; exit: Move; distance: number; children: React.ReactNode }> = ({
	duration,
	enter,
	exit,
	distance,
	children
}) => {
	const frame = useCurrentFrame();
	const arriving = enter ? 1 - progress(frame, 0, enter.frames, ease.inOut) : 0;
	const leaving = exit ? progress(frame, duration - exit.frames, exit.frames, ease.inOut) : 0;
	const offset = (arriving - leaving) * distance;
	return (
		<AbsoluteFill style={{ transform: `translate(${AXIS.entry.x * offset}px, ${AXIS.entry.y * offset}px)` }}>
			{children}
		</AbsoluteFill>
	);
};

/**
 * Three entries of the Registerfaltung, grown to the size of the screen, slide over the picture
 * along the entry axis and off again: the cut to and from the quiet, dark part of the film.
 * Each band's leading edge follows the fold axis (1, 0.45) like the fold of the mark.
 */
export const FoldWipe: React.FC<{ from: number; cover: number; uncover: number; hold?: number; fill: string }> = ({
	from,
	cover,
	uncover,
	hold = 0,
	fill
}) => (
	<Sequence from={from} durationInFrames={cover + hold + uncover} name="Faltung">
		<FoldBands cover={cover} hold={hold} uncover={uncover} fill={fill} />
	</Sequence>
);

const FoldBands: React.FC<{ cover: number; uncover: number; hold: number; fill: string }> = ({ cover, uncover, hold, fill }) => {
	const frame = useCurrentFrame();
	const { width, height } = VIDEO;
	const slope = 0.4;
	// The strip of three bands must cover the screen although it rises by `slope` across it.
	const band = (height + width * slope) / 3 + 24;
	const length = 4200;
	const travel = 4500;
	const stagger = 5;
	const fold = (h: number) => ({ x: h / 0.45, y: h });
	return (
		<AbsoluteFill>
			<svg width={width} height={height} style={{ position: 'absolute', inset: 0 }}>
				<g transform={`translate(${width / 2} ${height / 2})`}>
					{[0, 1, 2].map((index) => {
						const tIn = progress(frame, index * stagger, cover - 2 * stagger, ease.inOut);
						const tOut = progress(frame, cover + hold + index * stagger, uncover - 2 * stagger, ease.inOut);
						const c = (1 - tIn) * travel - tOut * travel;
						const v = (index - 1) * band;
						const center = { x: AXIS.entry.x * c, y: AXIS.entry.y * c + v };
						const half = length / 2;
						const a = { x: center.x - AXIS.entry.x * half, y: center.y - AXIS.entry.y * half };
						const b = { x: center.x + AXIS.entry.x * half, y: center.y + AXIS.entry.y * half };
						const up = fold(-band / 2);
						const down = fold(band / 2);
						const points = [
							[a.x + up.x, a.y + up.y],
							[b.x + up.x, b.y + up.y],
							[b.x + down.x, b.y + down.y],
							[a.x + down.x, a.y + down.y]
						]
							.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
							.join(' ');
						return <polygon key={index} points={points} fill={fill} />;
					})}
				</g>
			</svg>
		</AbsoluteFill>
	);
};
