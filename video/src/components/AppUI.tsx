import React from 'react';
import { color, shadow } from '../theme';
import { Icon, type IconName } from './Icon';

// Rebuilt pieces of the app's interface (app/src/routes/+layout.svelte, app.css), measured in the
// app's own CSS pixels. A screen is laid out at 1440 × 900 like the README's tour and scaled as a
// whole, so proportions stay those of the real app.

export type Section =
	| 'Aufgaben'
	| 'Fristen'
	| 'Auswertung'
	| 'Objekte'
	| 'Mieter'
	| 'Dienstleister'
	| 'Mietverträge'
	| 'Mietkonto'
	| 'Bank'
	| 'Betriebskosten'
	| 'Dokumente';

const groups: { label: string; sections: { label: Section; icon: IconName }[] }[] = [
	{
		label: 'Alltag',
		sections: [
			{ label: 'Aufgaben', icon: 'check' },
			{ label: 'Fristen', icon: 'calendar' },
			{ label: 'Auswertung', icon: 'trend' }
		]
	},
	{
		label: 'Bestand',
		sections: [
			{ label: 'Objekte', icon: 'building' },
			{ label: 'Mieter', icon: 'people' },
			{ label: 'Dienstleister', icon: 'wrench' },
			{ label: 'Mietverträge', icon: 'file' }
		]
	},
	{
		label: 'Verwaltung',
		sections: [
			{ label: 'Mietkonto', icon: 'wallet' },
			{ label: 'Bank', icon: 'bank' },
			{ label: 'Betriebskosten', icon: 'receipt' },
			{ label: 'Dokumente', icon: 'folder' }
		]
	}
];

export const SIDEBAR_WIDTH = 222;

/** The app's navigation; `reveal` (0 → 1) lets the entries arrive one after another. */
export const Sidebar: React.FC<{ active?: Section; reveal?: number }> = ({ active, reveal = 1 }) => {
	let index = 0;
	return (
		<div
			style={{
				width: SIDEBAR_WIDTH,
				flex: 'none',
				background: color.sidebar,
				borderRight: `1px solid ${color.line}`,
				display: 'flex',
				flexDirection: 'column',
				paddingTop: 10
			}}
		>
			{groups.map((group, groupIndex) => (
				<div key={group.label} style={{ padding: '8px 10px 10px', borderTop: groupIndex ? `1px solid ${color.line}` : undefined }}>
					<div style={{ fontSize: 12, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: color.muted, padding: '4px 10px 6px' }}>
						{group.label}
					</div>
					{group.sections.map((section) => {
						const isActive = section.label === active;
						const t = Math.min(1, Math.max(0, reveal * 14 - index++ * 0.9));
						return (
							<div
								key={section.label}
								style={{
									display: 'flex',
									alignItems: 'center',
									gap: 10,
									height: 32,
									padding: '0 8px',
									marginTop: 1,
									borderRadius: 10,
									background: isActive ? color.paper : undefined,
									boxShadow: isActive ? shadow.nav : undefined,
									fontSize: 15,
									fontWeight: isActive ? 600 : 400,
									color: color.ink,
									opacity: t,
									transform: `translateX(${(1 - t) * -12}px)`
								}}
							>
								<span
									style={{
										width: 24,
										height: 24,
										borderRadius: 12,
										display: 'grid',
										placeItems: 'center',
										background: isActive ? color.highlight : color.navTile,
										color: isActive ? '#000' : color.muted
									}}
								>
									<Icon name={section.icon} size={14} />
								</span>
								<span style={{ flex: 1 }}>{section.label}</span>
								{isActive ? <Icon name="chevron-right" size={14} color={color.muted} /> : null}
							</div>
						);
					})}
				</div>
			))}
			<div style={{ flex: 1 }} />
			<div style={{ padding: 10, borderTop: `1px solid ${color.line}` }}>
				<div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 8, background: color.paper, borderRadius: 10, border: `1px solid ${color.line}` }}>
					<span style={{ width: 32, height: 32, borderRadius: 8, background: color.ink, color: color.paper, fontSize: 12, fontWeight: 600, display: 'grid', placeItems: 'center' }}>VE</span>
					<span style={{ lineHeight: 1.25 }}>
						<span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>Dein Konto</span>
						<span style={{ display: 'block', fontSize: 12, color: color.muted }}>vermieterin@exa…</span>
					</span>
				</div>
			</div>
		</div>
	);
};

/** A browserless app window: sidebar and main area, at the app's size. */
export const AppWindow: React.FC<{
	width?: number;
	height?: number;
	active?: Section;
	sidebarReveal?: number;
	children: React.ReactNode;
	style?: React.CSSProperties;
}> = ({ width = 1440, height = 900, active, sidebarReveal = 1, children, style }) => (
	<div
		style={{
			width,
			height,
			display: 'flex',
			background: color.paper,
			borderRadius: 14,
			border: `1px solid ${color.line}`,
			boxShadow: shadow.lifted,
			overflow: 'hidden',
			...style
		}}
	>
		<Sidebar active={active} reveal={sidebarReveal} />
		<div style={{ flex: 1, position: 'relative', overflow: 'hidden', padding: '34px 44px' }}>{children}</div>
	</div>
);

export const PageTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
	<div style={{ fontSize: 34, fontWeight: 600, letterSpacing: '-0.03em', marginBottom: 22 }}>{children}</div>
);

export const Tabs: React.FC<{ items: string[]; active: string }> = ({ items, active }) => (
	<div style={{ display: 'flex', gap: 24, borderBottom: `1px solid ${color.line}`, marginBottom: 22, fontSize: 15 }}>
		{items.map((item) => (
			<div
				key={item}
				style={{
					padding: '0 0 10px',
					color: item === active ? color.ink : color.muted,
					fontWeight: item === active ? 500 : 400,
					borderBottom: item === active ? `2px solid ${color.ink}` : '2px solid transparent',
					marginBottom: -1
				}}
			>
				{item}
			</div>
		))}
	</div>
);

export const Card: React.FC<{ children: React.ReactNode; style?: React.CSSProperties }> = ({ children, style }) => (
	<div
		style={{
			background: color.paper,
			border: `1px solid ${color.line}`,
			borderRadius: 12,
			boxShadow: shadow.card,
			...style
		}}
	>
		{children}
	</div>
);

/** Rounded label of the app (.badge / .pill). */
export const Pill: React.FC<{ children: React.ReactNode; tone?: 'plain' | 'solid' | 'danger' | 'outline'; style?: React.CSSProperties }> = ({
	children,
	tone = 'plain',
	style
}) => {
	const tones = {
		plain: { background: color.hover, color: color.ink, border: '1px solid transparent' },
		solid: { background: color.ink, color: color.paper, border: `1px solid ${color.ink}` },
		danger: { background: color.dangerSubtle, color: color.danger, border: `1px solid ${color.dangerBorder}` },
		outline: { background: color.paper, color: color.ink, border: `1px solid ${color.line}` }
	} as const;
	return (
		<span
			style={{
				display: 'inline-flex',
				alignItems: 'center',
				gap: 6,
				padding: '3px 10px',
				borderRadius: 999,
				fontSize: 13,
				fontWeight: 500,
				whiteSpace: 'nowrap',
				...tones[tone],
				...style
			}}
		>
			{children}
		</span>
	);
};

export const Button: React.FC<{ children: React.ReactNode; primary?: boolean; pressed?: number; style?: React.CSSProperties }> = ({
	children,
	primary,
	pressed = 0,
	style
}) => (
	<span
		style={{
			display: 'inline-flex',
			alignItems: 'center',
			gap: 6,
			padding: '8px 14px',
			borderRadius: 8,
			fontSize: 14,
			fontWeight: 500,
			background: primary ? color.ink : color.paper,
			color: primary ? color.paper : color.ink,
			border: `1px solid ${primary ? color.ink : color.line}`,
			transform: `scale(${1 - pressed * 0.06})`,
			...style
		}}
	>
		{children}
	</span>
);
