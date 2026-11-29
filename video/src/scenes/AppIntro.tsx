import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { AppWindow, Card, PageTitle, Pill, Tabs } from '../components/AppUI';
import { Lockup } from '../components/Brand';
import { Count, Headline } from '../components/Type';
import { overview2026, years } from '../data';
import { decimal, euro } from '../lib/format';
import { ease, mix, progress } from '../lib/motion';
import { color } from '../theme';
import { OPENING_MARK_SIZE } from './Problem';

// 00:05 Die Anwendung. The mark grows its wordmark and the yellow block, then the app itself
// rises: navigation, the year in figures and every year since 2018.

const LOCKUP = { width: 489, height: 96 };

export const AppIntro: React.FC = () => {
	const frame = useCurrentFrame();

	// The lockup starts exactly where the opening left the mark: 300 px, centred.
	const settle = progress(frame, 10, 56, ease.inOut);
	const height = mix(OPENING_MARK_SIZE, 132, settle);
	const markCentreFromLeft = (48 / LOCKUP.height) * height;
	const width = (LOCKUP.width / LOCKUP.height) * height;
	const left = mix(960 - markCentreFromLeft, 960 - width / 2, settle);
	const leave = progress(frame, 150, 40, ease.in);

	// The app window rises from below and the camera settles on it.
	const rise = progress(frame, 160, 70, ease.out);
	const sidebar = progress(frame, 175, 60, ease.out);
	// At the end the camera dives into "Betriebskosten", which opens the next scene.
	const dive = progress(frame, 254, 46, ease.in);
	const drift = progress(frame, 170, 120, ease.soft);

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div
				style={{
					position: 'absolute',
					left,
					top: 540 - height / 2 - leave * 120,
					opacity: 1 - leave
				}}
			>
				<Lockup height={height} word={progress(frame, 26, 48, ease.out)} highlight={progress(frame, 62, 30, ease.inOut)} />
			</div>

			<div style={{ position: 'absolute', left: 120, top: 96, opacity: 1 - dive }}>
				<Headline lines={['Die Hausverwaltung', 'für private Vermieter.']} at={178} size={64} stagger={6} />
			</div>

			<div
				style={{
					position: 'absolute',
					left: 560,
					top: 280,
					// The camera dives into the navigation entry "Betriebskosten".
					transformOrigin: '110px 447px',
					transform: `translateY(${(1 - rise) * 700}px) scale(${mix(0.98, 1.02, drift) * mix(1, 6, dive)})`,
					opacity: rise * (1 - progress(frame, 284, 16, ease.in))
				}}
			>
				<AppWindow active={frame >= 234 ? 'Betriebskosten' : 'Auswertung'} sidebarReveal={sidebar}>
					<Overview frame={frame - 165} />
				</AppWindow>
			</div>
		</AbsoluteFill>
	);
};

const Kpi: React.FC<{ value: React.ReactNode; label: string; note?: string; at: number; frame: number; mark?: boolean; danger?: boolean }> = ({
	value,
	label,
	note,
	at,
	frame,
	mark,
	danger
}) => {
	const t = progress(frame, at, 40, ease.out);
	return (
		<Card style={{ padding: '18px 20px', opacity: t, transform: `translateY(${(1 - t) * 24}px)` }}>
			<div style={{ fontSize: 24, fontWeight: 600, letterSpacing: '-0.02em', color: danger ? color.danger : color.ink }}>
				<span style={{ background: mark ? color.highlight : undefined, padding: mark ? '0 4px' : undefined, marginLeft: mark ? -4 : 0 }}>{value}</span>
			</div>
			<div style={{ fontSize: 15, color: color.muted, marginTop: 4 }}>{label}</div>
			{note ? (
				<div style={{ marginTop: 14 }}>
					<Pill>{note}</Pill>
				</div>
			) : null}
		</Card>
	);
};

const Overview: React.FC<{ frame: number }> = ({ frame }) => {
	const max = 70000;
	const chartHeight = 250;
	return (
		<div>
			<PageTitle>Auswertung</PageTitle>
			<Tabs items={['Überblick', 'Rendite', 'Mieteinnahmen', 'Ausgaben', 'Nebenkosten', 'Prognose', 'Vergleich']} active="Überblick" />
			<div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14 }}>
				<Kpi frame={frame} at={0} value={<Count at={165} value={overview2026.income} format={(v) => euro(v)} />} label="Einnahmen 2026" note={`90,6 % von ${euro(overview2026.incomeTarget)} Soll`} />
				<Kpi frame={frame} at={6} value={euro(overview2026.expenses)} label="Ausgaben 2026" note="größter Posten: Darlehensrate" />
				<Kpi frame={frame} at={12} mark value={euro(overview2026.surplus, { sign: 'always' })} label="Überschuss 2026" note="Einnahmen minus Ausgaben" />
				<Kpi frame={frame} at={18} value={`${decimal(overview2026.rentPerSqm)} €/m²`} label="Ø Kaltmiete pro Monat" note="6 Einheiten, 318 m²" />
			</div>
			<div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginTop: 14 }}>
				<Kpi frame={frame} at={24} value="0 %" label="Leerstand · 0 Tage" />
				<Kpi frame={frame} at={30} danger value={euro(overview2026.arrears)} label="Rückstände heute" />
				<Kpi frame={frame} at={36} value={euro(overview2026.deposits)} label="Kautionen, die du heute verwahrst" />
			</div>
			<div style={{ fontSize: 18, fontWeight: 600, margin: '26px 0 12px' }}>Verlauf nach Jahren</div>
			<Card style={{ padding: '20px 24px' }}>
				<div style={{ display: 'flex', gap: 18, fontSize: 14, marginBottom: 14 }}>
					<Legend swatch={color.ink} label="Einnahmen" />
					<Legend swatch={color.chartExpense} label="Ausgaben" />
				</div>
				<div style={{ display: 'flex', alignItems: 'flex-end', gap: 22, height: chartHeight, borderBottom: `1px solid ${color.line}` }}>
					{years.map((year, index) => {
						const t = progress(frame, 24 + index * 3, 40, ease.out);
						return (
							<div key={year.year} style={{ flex: 1, display: 'flex', alignItems: 'flex-end', gap: 5, height: '100%', position: 'relative' }}>
								<div style={{ flex: 1, height: (year.income / max) * chartHeight * t, background: color.ink, borderRadius: '3px 3px 0 0' }} />
								<div style={{ flex: 1, height: (year.expenses / max) * chartHeight * t, background: color.chartExpense, borderRadius: '3px 3px 0 0' }} />
								<div style={{ position: 'absolute', bottom: -26, width: '100%', textAlign: 'center', fontSize: 13, color: color.muted }}>{year.year}</div>
							</div>
						);
					})}
				</div>
				<div style={{ height: 26 }} />
			</Card>
		</div>
	);
};

const Legend: React.FC<{ swatch: string; label: string; outline?: boolean }> = ({ swatch, label, outline }) => (
	<span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
		<span style={{ width: 11, height: 11, borderRadius: 3, background: swatch, border: outline ? `1.5px solid ${color.ink}` : undefined }} />
		{label}
	</span>
);
