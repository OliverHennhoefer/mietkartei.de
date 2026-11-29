import React from 'react';
import { useCurrentFrame } from 'remotion';
import { ease, mix, progress } from '../lib/motion';
import { color } from '../theme';

type RevealProps = {
	/** Frame the line starts to rise. */
	at: number;
	/** Frame the line starts to leave; omitted, it stays. */
	out?: number;
	duration?: number;
	children: React.ReactNode;
	style?: React.CSSProperties;
	/** 'up' leaves upwards like turning a register card; 'down' falls back. */
	exit?: 'up' | 'down';
};

/** A line of type that rises from behind a mask: the film's way of saying something. */
export const Reveal: React.FC<RevealProps> = ({ at, out, duration = 36, children, style, exit = 'up' }) => {
	const frame = useCurrentFrame();
	const enter = progress(frame, at, duration);
	const leave = out === undefined ? 0 : progress(frame, out, Math.round(duration * 0.75), ease.in);
	const y = mix(108, 0, enter) + (exit === 'up' ? -108 : 108) * leave;
	return (
		<span style={{ display: 'block', overflow: 'hidden', paddingBottom: '0.12em', marginBottom: '-0.12em', ...style }}>
			<span style={{ display: 'block', transform: `translateY(${y}%)`, willChange: 'transform' }}>{children}</span>
		</span>
	);
};

type HeadlineProps = {
	lines: React.ReactNode[];
	at: number;
	out?: number;
	stagger?: number;
	size?: number;
	tone?: 'light' | 'dark';
	style?: React.CSSProperties;
	weight?: number;
};

/** Display type of the website: Geist Medium, tight tracking, lines staggered by a few frames. */
export const Headline: React.FC<HeadlineProps> = ({ lines, at, out, stagger = 6, size = 96, tone = 'light', style, weight = 500 }) => (
	<div
		style={{
			fontSize: size,
			fontWeight: weight,
			letterSpacing: '-0.045em',
			lineHeight: 1.04,
			color: tone === 'light' ? color.ink : color.paper,
			...style
		}}
	>
		{lines.map((line, index) => (
			<Reveal key={index} at={at + index * stagger} out={out === undefined ? undefined : out + index * Math.round(stagger / 2)}>
				{line}
			</Reveal>
		))}
	</div>
);

/** Small caps label above a headline, as on the website (.eyebrow). */
export const Eyebrow: React.FC<{ at: number; out?: number; children: React.ReactNode; tone?: 'light' | 'dark'; style?: React.CSSProperties }> = ({
	at,
	out,
	children,
	tone = 'light',
	style
}) => (
	<div
		style={{
			fontSize: 20,
			fontWeight: 500,
			letterSpacing: '0.14em',
			textTransform: 'uppercase',
			color: tone === 'light' ? color.muted : color.nightMuted,
			...style
		}}
	>
		<Reveal at={at} out={out} duration={30}>
			{children}
		</Reveal>
	</div>
);

/** The yellow block of the lockup, sweeping in behind a word. */
export const Marker: React.FC<{ at: number; duration?: number; children: React.ReactNode; padding?: string }> = ({
	at,
	duration = 24,
	children,
	padding = '0 0.12em'
}) => {
	const frame = useCurrentFrame();
	const t = progress(frame, at, duration, ease.inOut);
	return (
		<span style={{ position: 'relative', display: 'inline-block', padding }}>
			<span
				style={{
					position: 'absolute',
					left: 0,
					top: '0.06em',
					bottom: '0.02em',
					width: `${t * 100}%`,
					background: color.highlight
				}}
			/>
			<span style={{ position: 'relative', color: t > 0.4 ? '#000' : undefined }}>{children}</span>
		</span>
	);
};

/** A number that counts up to its value; formatted by the caller. */
export const Count: React.FC<{ value: number; at: number; duration?: number; format: (value: number) => string }> = ({
	value,
	at,
	duration = 48,
	format
}) => {
	const frame = useCurrentFrame();
	const t = progress(frame, at, duration, ease.out);
	return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{format(value * t)}</span>;
};
