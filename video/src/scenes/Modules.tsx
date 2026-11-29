import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Pill } from '../components/AppUI';
import { Icon, type IconName } from '../components/Icon';
import { Headline, Marker } from '../components/Type';
import { everyday, portfolio } from '../data';
import { AXIS, ease, mix, progress } from '../lib/motion';
import { color, shadow } from '../theme';

// 00:38 Eine vernetzte Hausverwaltung. The rest of the app arrives card by card and stacks up
// like the entries of a Kartei: each new card slides in along the entry axis, the older ones
// step back and keep their tab in view.

const START = 46;
const STEP = 40;
const TAB = 58;

type Entry = { topic: string; icon: IconName; title: string; body: React.ReactNode };

const entries: Entry[] = [
	{
		topic: 'Objekte, Mieter und Mietverträge',
		icon: 'building',
		title: 'Objekte',
		body: (
			<div>
				{portfolio.properties.map((name, index) => (
					<div key={name} style={{ padding: '14px 0', borderTop: index ? `1px solid ${color.line}` : undefined }}>
						<div style={{ fontSize: 20, fontWeight: 600 }}>{name}</div>
						<div style={{ fontSize: 16, color: color.muted, marginTop: 2 }}>
							{index === 0 ? '4 Einheiten · 3 laufende Mietverträge · kein Leerstand' : '1 Einheit · 1 laufender Mietvertrag · kein Leerstand'}
						</div>
					</div>
				))}
			</div>
		)
	},
	{
		topic: 'Neuvermietung und Selbstauskunft',
		icon: 'key',
		title: 'Neuvermietung',
		body: (
			<div>
				<div style={{ fontSize: 18, lineHeight: 1.5 }}>
					Interessenten sammeln, ihre Selbstauskunft per Link einholen, vergleichen und den neuen Mieter mit einem Klick übernehmen.
				</div>
				<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22, padding: '14px 0', borderTop: `1px solid ${color.line}`, fontSize: 18 }}>
					<span>Wohnung 14 · Parkallee 8</span>
					<span style={{ color: color.muted }}>abgeschlossen 11.11.2026</span>
					<Pill tone="solid">Vermietet</Pill>
				</div>
			</div>
		)
	},
	{
		topic: 'Mieterportal',
		icon: 'user',
		title: 'Mieterportal',
		body: (
			<div>
				<div style={{ fontSize: 18, lineHeight: 1.5, marginBottom: 16 }}>Ein eigener Link je Mietvertrag. Die Mieter brauchen kein Konto.</div>
				{['Abrechnungen als PDF', 'Freigegebene Dokumente', 'Zählerstände melden', 'Schäden melden'].map((item) => (
					<div key={item} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '7px 0', fontSize: 18 }}>
						<Icon name="check" size={18} strokeWidth={2.2} />
						{item}
					</div>
				))}
			</div>
		)
	},
	{
		topic: 'Zählerstände und Schadensmeldungen',
		icon: 'wrench',
		title: 'Aufgaben',
		body: (
			<div>
				<div style={{ padding: '4px 0 14px' }}>
					<div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 19, fontWeight: 600 }}>
						{everyday.damage.title}
						<Pill tone="outline">Reparatur</Pill>
						<Pill tone="outline">vom Mieter gemeldet</Pill>
					</div>
					<div style={{ fontSize: 16, color: color.muted, marginTop: 6 }}>{everyday.damage.text}</div>
					<div style={{ fontSize: 16, color: color.muted, marginTop: 4 }}>{everyday.damage.by}</div>
				</div>
				<div style={{ padding: '14px 0', borderTop: `1px solid ${color.line}` }}>
					<div style={{ fontSize: 19, fontWeight: 600 }}>
						{everyday.meter.title} <span style={{ fontSize: 13, fontWeight: 500, letterSpacing: '0.08em', color: color.muted }}>MIETERPORTAL</span>
					</div>
					<div style={{ fontSize: 16, color: color.muted, marginTop: 4 }}>{everyday.meter.text}</div>
				</div>
			</div>
		)
	},
	{
		topic: 'Dokumente, Aufgaben und Fristen',
		icon: 'calendar',
		title: 'Fristen',
		body: (
			<div>
				{everyday.deadlines.map((deadline, index) => (
					<div key={deadline.title} style={{ display: 'flex', alignItems: 'center', gap: 18, padding: '11px 0', borderTop: index ? `1px solid ${color.line}` : undefined }}>
						<div style={{ width: 54, textAlign: 'center', border: `1px solid ${color.line}`, borderRadius: 8, padding: '4px 0' }}>
							<div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', color: color.muted }}>{deadline.month}</div>
							<div style={{ fontSize: 20, fontWeight: 600 }}>{deadline.day}</div>
						</div>
						<div style={{ flex: 1, fontSize: 19, fontWeight: 500 }}>{deadline.title}</div>
						<span style={{ fontSize: 16, fontWeight: 600, background: index === 0 ? color.highlight : undefined, padding: '1px 6px' }}>{deadline.when}</span>
					</div>
				))}
			</div>
		)
	}
];

export const Modules: React.FC = () => {
	const frame = useCurrentFrame();
	const arrived = entries.map((_, index) => progress(frame, START + index * STEP, 34, ease.out));
	const current = arrived.reduce((count, t) => count + (t > 0.5 ? 1 : 0), 0) - 1;

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: 120, top: 84 }}>
				<Headline
					lines={[
						'Der ganze Bestand.',
						<>
							In einer <Marker at={40}>Kartei.</Marker>
						</>
					]}
					at={10}
					size={72}
				/>
			</div>
			<div style={{ position: 'absolute', left: 120, top: 390 }}>
				{entries.map((entry, index) => {
					const t = progress(frame, 20 + index * 5, 30);
					const active = index === current;
					return (
						<div
							key={entry.topic}
							style={{
								display: 'flex',
								alignItems: 'center',
								gap: 18,
								height: 70,
								fontSize: 30,
								fontWeight: 500,
								letterSpacing: '-0.02em',
								color: index <= current ? color.ink : color.faint,
								opacity: t,
								transform: `translateX(${(1 - t) * -20}px)`
							}}
						>
							<span style={{ width: 14, height: 14, background: active ? color.highlight : 'transparent', border: `1.5px solid ${index <= current ? color.ink : color.faint}` }} />
							{entry.topic}
						</div>
					);
				})}
			</div>

			{entries.map((entry, index) => {
				const t = arrived[index];
				// How far this card has stepped back behind the newer ones.
				const depth = arrived.slice(index + 1).reduce((sum, later) => sum + later, 0);
				const offset = (1 - t) * 900;
				const x = 1000 + AXIS.entry.x * offset;
				const y = 330 + AXIS.entry.y * offset + (4 - depth) * TAB;
				return (
					<div
						key={entry.title}
						style={{
							position: 'absolute',
							left: x,
							top: y,
							width: 800,
							height: 430,
							background: color.paper,
							border: `1px solid ${color.line}`,
							borderRadius: 14,
							boxShadow: shadow.raised,
							transform: `scale(${mix(1, 0.94, Math.min(1, depth / 4))})`,
							transformOrigin: '50% 0',
							opacity: t > 0 ? 1 : 0,
							overflow: 'hidden'
						}}
					>
						<div style={{ display: 'flex', alignItems: 'center', gap: 12, height: TAB, padding: '0 26px', borderBottom: `1px solid ${color.line}`, background: color.sidebar, fontSize: 19, fontWeight: 600 }}>
							<span style={{ width: 28, height: 28, borderRadius: 14, background: depth < 0.5 ? color.highlight : color.navTile, display: 'grid', placeItems: 'center' }}>
								<Icon name={entry.icon} size={15} color="#000" />
							</span>
							{entry.title}
						</div>
						<div style={{ padding: '18px 26px' }}>{entry.body}</div>
					</div>
				);
			})}
		</AbsoluteFill>
	);
};
