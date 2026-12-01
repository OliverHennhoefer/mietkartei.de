import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Reveal } from '../components/Type';
import { ease, progress } from '../lib/motion';
import { color } from '../theme';
import { AppWindow, type Pointer, type Shot, type Spot } from './stage';

export type Point = { at: number; text: string };

export type ChapterProps = {
	index: number;
	total: number;
	title: string[];
	body: string;
	points: Point[];
	shots: Shot[];
	spots?: Spot[];
	pointer?: Pointer;
	/** Drawn inside the window, above the screen (the PDF, the chat). */
	inside?: React.ReactNode;
	/** Drawn over the whole picture (the tenant's phone). */
	over?: React.ReactNode;
};

const LEFT = 120;
const COLUMN = 520;

/**
 * One feature: what it is for on the left, said in a few words, and the app doing it on the
 * right. The points below the text follow the demonstration; the one being shown is dark and
 * carries the yellow block, the ones shown before stay readable in grey.
 */
export const Chapter: React.FC<ChapterProps> = ({ index, total, title, body, points, shots, spots, pointer, inside, over }) => {
	const frame = useCurrentFrame();
	const current = points.reduce((last, point, i) => (frame >= point.at ? i : last), -1);
	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: LEFT, top: 196, width: COLUMN }}>
				<div style={{ fontSize: 22, fontWeight: 500, letterSpacing: '0.12em', color: color.muted, fontVariantNumeric: 'tabular-nums' }}>
					<Reveal at={8} duration={30}>
						{String(index).padStart(2, '0')} / {total}
					</Reveal>
				</div>
				<div style={{ marginTop: 22, fontSize: 64, fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1.04 }}>
					{title.map((line, i) => (
						<Reveal key={line} at={14 + i * 6}>
							{line}
						</Reveal>
					))}
				</div>
				<div
					style={{
						marginTop: 28,
						fontSize: 25,
						lineHeight: 1.45,
						color: color.muted,
						opacity: progress(frame, 30, 30),
						transform: `translateY(${(1 - progress(frame, 30, 40)) * 18}px)`
					}}
				>
					{body}
				</div>
				<div style={{ marginTop: 40, display: 'flex', flexDirection: 'column', gap: 16 }}>
					{points.map((point, i) => {
						const on = progress(frame, point.at, 24);
						const active = i === current;
						const fill = active ? progress(frame, point.at, 22, ease.inOut) : 0;
						return (
							<div
								key={point.text}
								style={{
									display: 'flex',
									gap: 16,
									alignItems: 'baseline',
									fontSize: 24,
									lineHeight: 1.35,
									fontWeight: 450,
									color: active ? color.ink : color.muted,
									opacity: on,
									transform: `translateX(${(1 - on) * -16}px)`
								}}
							>
								<span style={{ position: 'relative', flex: 'none', width: 14, height: 14, top: 1, border: `2px solid ${active ? color.ink : color.faint}`, borderRadius: 3, overflow: 'hidden' }}>
									<span style={{ position: 'absolute', inset: 0, width: `${fill * 100}%`, background: color.highlight }} />
								</span>
								<span>{point.text}</span>
							</div>
						);
					})}
				</div>
			</div>
			<Register index={index} total={total} />
			<AppWindow shots={shots} spots={spots} pointer={pointer} enter={4}>
				{inside}
			</AppWindow>
			{over}
		</AbsoluteFill>
	);
};

/** The film's progress as the tabs of a card index: done in ink, the current one yellow. */
const Register: React.FC<{ index: number; total: number }> = ({ index, total }) => (
	<div style={{ position: 'absolute', left: LEFT, top: 902, display: 'flex', gap: 7 }}>
		{Array.from({ length: total }, (_, i) => {
			const n = i + 1;
			return (
				<span
					key={n}
					style={{
						width: 24,
						height: 8,
						borderRadius: 2,
						background: n === index ? color.highlight : n < index ? color.ink : color.line,
						boxShadow: n === index ? `inset 0 0 0 1px ${color.ink}` : undefined
					}}
				/>
			);
		})}
	</div>
);
