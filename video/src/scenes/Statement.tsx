import React from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from 'remotion';
import { Icon } from '../components/Icon';
import { Count, Eyebrow, Headline, Marker } from '../components/Type';
import { type KeyName, schmidt, statement } from '../data';
import { euro } from '../lib/format';
import { ease, mix, progress } from '../lib/motion';
import { color, shadow } from '../theme';

// 00:10 Nebenkostenabrechnung. Receipts flow through their allocation keys to the three tenants
// of Lindenstraße 12. Then one tenant's share opens up with its calculation, and turns into the
// PDF the tenant receives. The point is transparency: every amount shows how it came about.

const ROW = { x: 120, top: 370, width: 540, height: 68 };
const KEY = { x: 820, width: 320, height: 92 };
const LEASE = { x: 1300, width: 500, height: 138, centres: [470, 640, 810] };

const keyOrder: KeyName[] = ['persons', 'area', 'heat'];
const rowCentre = (index: number) => ROW.top + index * ROW.height + ROW.height / 2;

function keyCentres() {
	const centres = {} as Record<KeyName, number>;
	keyOrder.forEach((key) => {
		const rows = statement.receipts.map((r, i) => (r.key === key ? rowCentre(i) : null)).filter((y): y is number => y !== null);
		centres[key] = rows.reduce((a, b) => a + b) / rows.length;
	});
	// Keep the key cards apart.
	centres.persons = Math.min(centres.persons, centres.area - KEY.height - 24);
	centres.heat = Math.max(centres.heat, centres.area + KEY.height + 24);
	return centres;
}

const Curve: React.FC<{ from: [number, number]; to: [number, number]; t: number; dim: number; width?: number }> = ({ from, to, t, dim, width = 1.5 }) => {
	const mid = (from[0] + to[0]) / 2;
	return (
		<path
			d={`M${from[0]} ${from[1]} C${mid} ${from[1]} ${mid} ${to[1]} ${to[0]} ${to[1]}`}
			fill="none"
			stroke={color.ink}
			strokeWidth={width}
			pathLength={1}
			strokeDasharray={1}
			strokeDashoffset={1 - t}
			opacity={(t > 0 ? 0.55 : 0) * (1 - dim)}
		/>
	);
};

export const Statement: React.FC = () => {
	const frame = useCurrentFrame();
	const keys = keyCentres();
	const focus = progress(frame, 290, 46, ease.inOut);
	const toPdf = progress(frame, 470, 50, ease.inOut);

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: 120, top: 76 }}>
				<Eyebrow at={4}>{statement.title}</Eyebrow>
				<div style={{ height: 18 }} />
				<Headline
					lines={[
						'Nebenkosten.',
						<>
							<Marker at={44}>Nachvollziehbar</Marker> abgerechnet.
						</>
					]}
					at={10}
					size={72}
				/>
			</div>

			{/* Flow: receipts → allocation keys → tenants */}
			<svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>
				{statement.receipts.map((receipt, index) => (
					<Curve
						key={receipt.name}
						from={[ROW.x + ROW.width, rowCentre(index)]}
						to={[KEY.x, keys[receipt.key as KeyName]]}
						t={progress(frame, 104 + index * 5, 46, ease.inOut)}
						dim={focus}
					/>
				))}
				{statement.others.keys.map((key, index) => (
					<Curve
						key={`others-${key}`}
						from={[ROW.x + ROW.width, rowCentre(statement.receipts.length)]}
						to={[KEY.x, keys[key]]}
						t={progress(frame, 104 + (statement.receipts.length + index) * 5, 46, ease.inOut)}
						dim={focus}
					/>
				))}
				{keyOrder.flatMap((key, k) =>
					LEASE.centres.map((y, l) => (
						<Curve
							key={`${key}${l}`}
							from={[KEY.x + KEY.width, keys[key]]}
							to={[LEASE.x, y]}
							t={progress(frame, 160 + k * 8 + l * 4, 46, ease.inOut)}
							dim={focus}
						/>
					))
				)}
			</svg>

			<div style={{ position: 'absolute', left: ROW.x, top: ROW.top - 40, fontSize: 18, color: color.muted, opacity: progress(frame, 24, 30) * (1 - focus) }}>
				Belege · {euro(statement.total)}
			</div>
			<div style={{ position: 'absolute', left: KEY.x, top: ROW.top - 40, fontSize: 18, color: color.muted, opacity: progress(frame, 104, 30) * (1 - focus) }}>
				Umlageschlüssel
			</div>
			<div style={{ position: 'absolute', left: LEASE.x, top: ROW.top - 40, fontSize: 18, color: color.muted, opacity: progress(frame, 160, 30) * (1 - focus) }}>
				Anteil je Mietvertrag
			</div>

			{statement.receipts.map((receipt, index) => {
				const t = progress(frame, 30 + index * 8, 36);
				return (
					<div
						key={receipt.name}
						style={{
							position: 'absolute',
							left: ROW.x,
							top: ROW.top + index * ROW.height + 6,
							width: ROW.width,
							height: ROW.height - 12,
							display: 'flex',
							alignItems: 'center',
							justifyContent: 'space-between',
							padding: '0 18px',
							background: color.paper,
							border: `1px solid ${color.line}`,
							borderRadius: 10,
							opacity: t * (1 - focus),
							transform: `translateX(${(1 - t) * -30}px)`
						}}
					>
						<span style={{ lineHeight: 1.2 }}>
							<span style={{ display: 'block', fontSize: 17, fontWeight: 500, whiteSpace: 'nowrap' }}>{receipt.name.replace(' 01.03.2025 – 28.02.2026', '')}</span>
							<span style={{ display: 'block', fontSize: 14, color: color.muted }}>{receipt.category}</span>
						</span>
						<span style={{ fontSize: 17, fontVariantNumeric: 'tabular-nums' }}>{euro(receipt.amount)}</span>
					</div>
				);
			})}

			<OtherReceipts frame={frame} focus={focus} />

			{keyOrder.map((key, index) => {
				const t = progress(frame, 120 + index * 8, 36);
				const info = statement.keys[key];
				return (
					<div
						key={key}
						style={{
							position: 'absolute',
							left: KEY.x,
							top: keys[key] - KEY.height / 2,
							width: KEY.width,
							height: KEY.height,
							padding: '16px 20px',
							background: color.ink,
							color: color.paper,
							borderRadius: 10,
							opacity: t * (1 - focus),
							transform: `scale(${mix(0.92, 1, t)})`
						}}
					>
						<div style={{ fontSize: 20, fontWeight: 600 }}>{info.label}</div>
						<div style={{ fontSize: 16, opacity: 0.7, marginTop: 4 }}>{info.detail}</div>
					</div>
				);
			})}

			{statement.leases.map((lease, index) => {
				const t = progress(frame, 176 + index * 8, 36);
				const isSchmidt = lease.tenant === 'Armin Schmidt';
				const fade = isSchmidt ? 0 : focus;
				const lift = isSchmidt ? focus : 0;
				return (
					<div
						key={lease.tenant}
						style={{
							position: 'absolute',
							left: mix(LEASE.x, 120, lift),
							top: mix(LEASE.centres[index] - LEASE.height / 2, 330, lift),
							width: mix(LEASE.width, 1120, lift),
							height: LEASE.height,
							padding: '20px 24px',
							background: color.paper,
							border: `1px solid ${color.line}`,
							borderRadius: 12,
							boxShadow: shadow.raised,
							opacity: t * (1 - fade) * (1 - toPdf),
							display: 'flex',
							justifyContent: 'space-between'
						}}
					>
						<div>
							<div style={{ fontSize: 20, fontWeight: 600, whiteSpace: 'nowrap' }}>{lease.tenant}</div>
							<div style={{ fontSize: 16, color: color.muted, marginTop: 4, whiteSpace: 'nowrap' }}>{lease.unit}</div>
							<div style={{ fontSize: 16, color: color.muted, marginTop: 2, whiteSpace: 'nowrap' }}>
								{lease.area} m² · {lease.persons} {lease.persons === 1 ? 'Person' : 'Personen'} · 365 von 365 Tagen
							</div>
						</div>
						<div style={{ textAlign: 'right' }}>
							<div style={{ fontSize: 28, fontWeight: 600, letterSpacing: '-0.02em', whiteSpace: 'nowrap' }}>
								<Count value={lease.costs} at={196 + index * 8} duration={56} format={(v) => euro(v)} />
							</div>
							<div style={{ fontSize: 15, color: color.muted, marginTop: 4 }}>Kosten gesamt</div>
						</div>
					</div>
				);
			})}

			<Calculation frame={frame} focus={focus} toPdf={toPdf} />
			<Capabilities frame={frame} toPdf={toPdf} />
			<Pdf frame={frame} toPdf={toPdf} />
		</AbsoluteFill>
	);
};

const OtherReceipts: React.FC<{ frame: number; focus: number }> = ({ frame, focus }) => {
	const index = statement.receipts.length;
	const t = progress(frame, 30 + index * 8, 36);
	return (
		<div
			style={{
				position: 'absolute',
				left: ROW.x,
				top: ROW.top + index * ROW.height + 6,
				width: ROW.width,
				height: ROW.height - 12,
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'space-between',
				padding: '0 18px',
				border: `1px dashed ${color.faint}`,
				borderRadius: 10,
				opacity: t * (1 - focus),
				transform: `translateX(${(1 - t) * -30}px)`
			}}
		>
			<span style={{ lineHeight: 1.2 }}>
				<span style={{ display: 'block', fontSize: 17, fontWeight: 500 }}>{statement.others.count} weitere Belege</span>
				<span style={{ display: 'block', fontSize: 14, color: color.muted }}>{statement.others.note}</span>
			</span>
			<span style={{ fontSize: 17, fontVariantNumeric: 'tabular-nums' }}>{euro(statement.others.amount)}</span>
		</div>
	);
};

const lines = [
	{ label: 'Grundsteuer 2025', total: euro(schmidt.grundsteuer.total), way: schmidt.grundsteuer.way, share: schmidt.grundsteuer.share },
	{ label: 'Frischwasser 2025', total: euro(schmidt.water.total), way: schmidt.water.way, share: schmidt.water.share },
	{ label: 'Erdgas 2025', total: `${euro(schmidt.gas.total)} − ${euro(schmidt.gas.co2)} CO₂`, way: schmidt.gas.way, share: schmidt.gas.share },
	{ label: 'Wohngebäudeversicherung', total: euro(schmidt.insurance.total), way: schmidt.insurance.way, share: schmidt.insurance.share }
];

const Calculation: React.FC<{ frame: number; focus: number; toPdf: number }> = ({ frame, focus, toPdf }) => (
	<div style={{ position: 'absolute', left: 120, top: 490, width: 1120, opacity: focus * (1 - toPdf), transform: `translateY(${-toPdf * 40}px)` }}>
		{lines.map((line, index) => {
			const t = progress(frame, 330 + index * 20, 36);
			return (
				<div
					key={line.label}
					style={{
						display: 'grid',
						gridTemplateColumns: '300px 1fr 150px',
						alignItems: 'baseline',
						gap: 24,
						padding: '18px 24px',
						borderBottom: `1px solid ${color.line}`,
						opacity: t,
						transform: `translateY(${(1 - t) * 16}px)`
					}}
				>
					<div>
						<div style={{ fontSize: 19, fontWeight: 500 }}>{line.label}</div>
						<div style={{ fontSize: 15, color: color.muted, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>{line.total}</div>
					</div>
					<div style={{ fontSize: 18, lineHeight: 1.45 }}>
						<Marker at={350 + index * 20} duration={30} padding="0 0.2em">
							{line.way}
						</Marker>
					</div>
					<div style={{ fontSize: 22, fontWeight: 600, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{euro(line.share)}</div>
				</div>
			);
		})}
	</div>
);

const capabilities = [
	['Tagesgenau umgelegt', '306 von 306 Tagen'],
	['Mieterwechsel und Leerstand', 'Leerstand trägt der Vermieter'],
	['Nach Verbrauch', '7.310 von 23.280 kWh'],
	['Heizkosten und CO₂-Aufteilung', `40 % CO₂-Anteil Vermieter: ${euro(statement.co2Landlord)}`],
	['Rechenweg zu jedem Betrag', 'für jeden Mieter']
];

const Capabilities: React.FC<{ frame: number; toPdf: number }> = ({ frame, toPdf }) => (
	<div style={{ position: 'absolute', left: 1360, top: 360, width: 460, opacity: 1 - toPdf }}>
		{capabilities.map(([title, detail], index) => {
			const t = progress(frame, 340 + index * 14, 32);
			return (
				<div key={title} style={{ display: 'flex', gap: 16, padding: '16px 0', borderTop: index ? `1px solid ${color.line}` : undefined, opacity: t, transform: `translateX(${(1 - t) * 24}px)` }}>
					<span style={{ width: 30, height: 30, borderRadius: 15, background: color.highlight, display: 'grid', placeItems: 'center', flex: 'none' }}>
						<Icon name="check" size={17} color="#000" strokeWidth={2.2} />
					</span>
					<span>
						<span style={{ display: 'block', fontSize: 21, fontWeight: 600 }}>{title}</span>
						<span style={{ display: 'block', fontSize: 16, color: color.muted, marginTop: 2 }}>{detail}</span>
					</span>
				</div>
			);
		})}
	</div>
);

const Pdf: React.FC<{ frame: number; toPdf: number }> = ({ frame, toPdf }) => {
	const sheetWidth = 660;
	const sheetHeight = (sheetWidth * 2339) / 1654;
	const back = progress(frame, 500, 50);
	const callout = progress(frame, 512, 40);
	return (
		<>
			<div
				style={{
					position: 'absolute',
					left: 1230 + back * 120,
					top: 150 - back * 30 + (1 - toPdf) * 900,
					width: sheetWidth,
					height: sheetHeight,
					boxShadow: shadow.raised,
					border: `1px solid ${color.line}`,
					opacity: back
				}}
			>
				<Img src={staticFile('abrechnung/seite-5.png')} style={{ width: '100%', height: '100%' }} />
			</div>
			<div
				style={{
					position: 'absolute',
					left: 1140,
					top: 190 + (1 - toPdf) * 900,
					width: sheetWidth,
					height: sheetHeight,
					boxShadow: shadow.lifted,
					border: `1px solid ${color.line}`
				}}
			>
				<Img src={staticFile('abrechnung/seite-1.png')} style={{ width: '100%', height: '100%' }} />
			</div>
			<div style={{ position: 'absolute', left: 120, top: 420, width: 860, opacity: callout, transform: `translateY(${(1 - callout) * 20}px)` }}>
				<div style={{ fontSize: 22, color: color.muted }}>Armin Schmidt · Wohnung EG links</div>
				<div style={{ fontSize: 76, fontWeight: 600, letterSpacing: '-0.04em', marginTop: 10 }}>
					<Marker at={530} padding="0 0.14em">
						Nachzahlung {euro(schmidt.result)}
					</Marker>
				</div>
				<div style={{ fontSize: 22, color: color.ink, marginTop: 18, fontVariantNumeric: 'tabular-nums' }}>
					Kosten {euro(schmidt.costs)} − Vorauszahlungen {euro(schmidt.prepaid)}
				</div>
				<div style={{ fontSize: 22, color: color.muted, marginTop: 36, lineHeight: 1.45 }}>
					Ein PDF für jeden Mieter, mit Rechenweg
					<br />
					und Prüfprotokoll als Anlage.
				</div>
			</div>
		</>
	);
};
