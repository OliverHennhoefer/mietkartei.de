import React from 'react';
import { color, shadow } from '../theme';

/** A sheet of paper: the raw material of a landlord's year before it is in order. */
export const Paper: React.FC<{ width: number; height?: number; children: React.ReactNode; style?: React.CSSProperties; pad?: number }> = ({
	width,
	height,
	children,
	style,
	pad = 22
}) => (
	<div
		style={{
			width,
			height,
			padding: pad,
			background: color.paper,
			border: `1px solid ${color.line}`,
			boxShadow: shadow.raised,
			color: color.ink,
			fontSize: 14,
			lineHeight: 1.4,
			overflow: 'hidden',
			...style
		}}
	>
		{children}
	</div>
);

/** Grey bars standing in for running text that is too small to read anyway. */
export const TextLines: React.FC<{ widths: number[]; gap?: number; height?: number; tone?: string }> = ({
	widths,
	gap = 9,
	height = 6,
	tone = '#e3e3e3'
}) => (
	<div style={{ display: 'flex', flexDirection: 'column', gap }}>
		{widths.map((width, index) => (
			<div key={index} style={{ width: `${width}%`, height, background: tone, borderRadius: 1 }} />
		))}
	</div>
);

export const Row: React.FC<{ children: React.ReactNode; style?: React.CSSProperties }> = ({ children, style }) => (
	<div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, ...style }}>{children}</div>
);
