import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Mark } from '../components/Brand';
import { Paper, Row, TextLines } from '../components/Paper';
import { Headline } from '../components/Type';
import { brand } from '../generated/brand';
import { ease, mix, progress } from '../lib/motion';
import { color } from '../theme';

// 00:00 Das Problem. A year of a landlord's paper piles up: a spreadsheet, the bank statement,
// invoices, the lease, a tax notice, a deadline. Then everything turns onto the axes of the
// Registerfaltung and folds into the mark.

/** Size of the mark this scene ends on; the next scene starts with the same mark. */
export const OPENING_MARK_SIZE = 300;

type Fragment = {
	x: number;
	y: number;
	rotate: number;
	depth: number;
	/** Entry of the mark the fragment folds into: 0 spine and fold, 1 middle, 2 lower. */
	entry: 0 | 1 | 2;
	at: number;
	node: React.ReactNode;
};

const cell: React.CSSProperties = { borderRight: `1px solid ${color.line}`, borderBottom: `1px solid ${color.line}`, padding: '4px 8px', whiteSpace: 'nowrap' };

const spreadsheet = (
	<Paper width={470} pad={0} style={{ fontSize: 13 }}>
		<div style={{ padding: '10px 14px', borderBottom: `1px solid ${color.line}`, fontWeight: 600, display: 'flex', justifyContent: 'space-between' }}>
			<span>Mieten 2025 final (2).xlsx</span>
			<span style={{ color: color.muted, fontWeight: 400 }}>Tabelle1</span>
		</div>
		<div style={{ display: 'grid', gridTemplateColumns: '28px 1.4fr 1fr 1fr 1fr', fontVariantNumeric: 'tabular-nums' }}>
			{['', 'A', 'B', 'C', 'D'].map((h) => (
				<div key={h} style={{ ...cell, background: color.subtle, color: color.muted, textAlign: 'center' }}>{h}</div>
			))}
			{[
				['1', 'Mieter', 'Okt', 'Nov', 'Dez'],
				['2', 'Berger', '1.210', '1.210', '?'],
				['3', 'Schmidt', '990', '990', ''],
				['4', 'Yılmaz', '970,61', '', ''],
				['5', 'Summe', '#BEZUG!', '2.200', '']
			].map((row) =>
				row.map((value, index) => (
					<div key={row[0] + index} style={{ ...cell, color: index === 0 ? color.muted : value === '#BEZUG!' ? color.danger : color.ink, textAlign: index === 0 ? 'center' : index > 1 ? 'right' : 'left', background: index === 0 ? color.subtle : undefined }}>
						{value}
					</div>
				))
			)}
		</div>
	</Paper>
);

const statementPaper = (
	<Paper width={430}>
		<div style={{ fontWeight: 600 }}>Berliner Sparkasse</div>
		<div style={{ color: color.muted, marginBottom: 12 }}>Kontoauszug 11/2026 · Mietkonto</div>
		{[
			['02.11.', 'Havelland Hausverwaltung', '−415,00'],
			['03.11.', 'Tomasz Nowak', '+1.045,00'],
			['03.11.', 'Julia Weber', '+1.174,00'],
			['03.11.', 'Armin Schmidt', '+990,00'],
			['15.11.', 'GASAG AG', '−257,05']
		].map(([date, name, amount]) => (
			<Row key={name} style={{ borderTop: `1px solid ${color.line}`, padding: '5px 0', fontVariantNumeric: 'tabular-nums' }}>
				<span style={{ color: color.muted, width: 52 }}>{date}</span>
				<span style={{ flex: 1 }}>{name}</span>
				<span>{amount}</span>
			</Row>
		))}
	</Paper>
);

const gasInvoice = (
	<Paper width={340}>
		<div style={{ fontWeight: 600 }}>GASAG AG</div>
		<div style={{ color: color.muted, marginBottom: 14 }}>Jahresabrechnung Erdgas 2025</div>
		<TextLines widths={[92, 80, 86]} />
		<Row style={{ marginTop: 16, borderTop: `1px solid ${color.ink}`, paddingTop: 8, fontWeight: 600 }}>
			<span>Rechnungsbetrag</span>
			<span>3.084,60 €</span>
		</Row>
		<div style={{ color: color.muted, fontSize: 12, marginTop: 6 }}>davon CO₂-Kosten: siehe Seite 3</div>
	</Paper>
);

const lease = (
	<Paper width={330} height={400}>
		<div style={{ fontWeight: 600, fontSize: 16, textAlign: 'center', marginBottom: 4 }}>Mietvertrag für Wohnraum</div>
		<div style={{ color: color.muted, textAlign: 'center', marginBottom: 16, fontSize: 12 }}>Lindenstraße 12 · Wohnung EG links</div>
		<div style={{ fontWeight: 600, fontSize: 12, marginBottom: 8 }}>§ 1 Mietsache</div>
		<TextLines widths={[96, 90, 94, 60]} />
		<div style={{ fontWeight: 600, fontSize: 12, margin: '16px 0 8px' }}>§ 3 Miete und Betriebskosten</div>
		<TextLines widths={[94, 88, 97, 72, 90]} />
		<div style={{ fontWeight: 600, fontSize: 12, margin: '16px 0 8px' }}>§ 4 Kaution</div>
		<TextLines widths={[90, 54]} />
	</Paper>
);

const taxNotice = (
	<Paper width={320}>
		<div style={{ color: color.muted, fontSize: 12 }}>Finanzamt Friedrichshain-Kreuzberg</div>
		<div style={{ fontWeight: 600, margin: '6px 0 12px' }}>Bescheid über Grundsteuer 2025</div>
		<TextLines widths={[88, 72]} />
		<Row style={{ marginTop: 14, fontWeight: 600 }}>
			<span>Jahresbetrag</span>
			<span>724,00 €</span>
		</Row>
	</Paper>
);

const water = (
	<Paper width={330}>
		<div style={{ fontWeight: 600 }}>Berliner Wasserbetriebe</div>
		<div style={{ color: color.muted, marginBottom: 12 }}>Frischwasser 2025</div>
		<TextLines widths={[84, 92]} />
		<Row style={{ marginTop: 14, fontWeight: 600 }}>
			<span>Betrag</span>
			<span>613,60 €</span>
		</Row>
	</Paper>
);

const deadline = (
	<Paper width={250} style={{ borderColor: color.ink }}>
		<div style={{ fontSize: 12, letterSpacing: '0.1em', fontWeight: 600, color: color.muted }}>FRIST</div>
		<div style={{ fontSize: 22, fontWeight: 600, margin: '6px 0 4px', letterSpacing: '-0.02em' }}>
			<span style={{ background: color.highlight, padding: '0 4px' }}>31.12.2026</span>
		</div>
		<div>Nebenkostenabrechnung 2025 zustellen</div>
	</Paper>
);

const fragments: Fragment[] = [
	{ x: 1090, y: 150, rotate: -5, depth: 0.9, entry: 0, at: 4, node: spreadsheet },
	{ x: 1480, y: 470, rotate: 6, depth: 1.1, entry: 1, at: 12, node: statementPaper },
	{ x: 820, y: 640, rotate: 4, depth: 1, entry: 2, at: 20, node: gasInvoice },
	{ x: 1560, y: 60, rotate: 8, depth: 0.8, entry: 0, at: 26, node: lease },
	{ x: 1180, y: 560, rotate: -7, depth: 1.2, entry: 1, at: 32, node: taxNotice },
	{ x: 1500, y: 790, rotate: -3, depth: 0.95, entry: 2, at: 38, node: water },
	{ x: 1020, y: 400, rotate: -9, depth: 1.25, entry: 1, at: 46, node: deadline }
];

/** Centre of each entry of the mark in screen pixels, for a mark of OPENING_MARK_SIZE at the centre. */
function entryCentres() {
	const scale = OPENING_MARK_SIZE / 96;
	return brand.mark.map((entry) => {
		const numbers = entry.d.match(/-?\d+(\.\d+)?/g)!.map(Number);
		const xs = numbers.filter((_, i) => i % 2 === 0);
		const ys = numbers.filter((_, i) => i % 2 === 1);
		const cx = xs.reduce((a, b) => a + b) / xs.length;
		const cy = ys.reduce((a, b) => a + b) / ys.length;
		// The lockup's group transform: translate(48 48) scale(1.0263) translate(-48 -46).
		const mx = 48 + 1.026315789 * (cx - 48);
		const my = 48 + 1.026315789 * (cy - 46);
		return { x: 960 + (mx - 48) * scale, y: 540 + (my - 48) * scale };
	});
}

export const Problem: React.FC = () => {
	const frame = useCurrentFrame();
	const centres = entryCentres();
	// The camera drifts in while the pile grows.
	const push = mix(1, 1.05, progress(frame, 0, 200, ease.soft));
	// Order: everything rotates onto the entry axis and folds into the mark.
	const order = progress(frame, 186, 62, ease.inOut);
	const vanish = progress(frame, 222, 34, ease.in);
	const build = progress(frame, 226, 50, ease.out);

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<AbsoluteFill style={{ transform: `scale(${push})`, transformOrigin: '1300px 500px' }}>
				{fragments.map((fragment, index) => {
					const arrive = progress(frame, fragment.at, 30, ease.out);
					const drift = (frame / 60) * 10 * fragment.depth;
					const target = centres[fragment.entry];
					const x = mix(fragment.x - drift, target.x, order);
					const y = mix(fragment.y + (1 - arrive) * 40 + drift * 0.3, target.y, order);
					const rotate = mix(fragment.rotate, 0, order);
					const scale = mix(fragment.depth * mix(1.04, 1, arrive), 0.16, order);
					return (
						<div
							key={index}
							style={{
								position: 'absolute',
								left: 0,
								top: 0,
								// The fragment's own top left sits on (x, y) while scattered and its centre on the
								// entry's centre once in order, sheared onto the entry axis.
								transform: `translate(${x}px, ${y}px) translate(${-50 * order}%, ${-50 * order}%) rotate(${rotate}deg) skewY(${-21.8 * order}deg) scale(${scale})`,
								transformOrigin: `${50 * order}% ${50 * order}%`,
								opacity: arrive * (1 - vanish)
							}}
						>
							{fragment.node}
						</div>
					);
				})}
			</AbsoluteFill>
			<AbsoluteFill style={{ justifyContent: 'center', paddingLeft: 140 }}>
				<Headline lines={['Vermieten sollte', 'einfacher sein.']} at={40} out={170} size={112} />
			</AbsoluteFill>
			<AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center' }}>
				<Mark size={OPENING_MARK_SIZE} build={build} travel={34} />
			</AbsoluteFill>
		</AbsoluteFill>
	);
};
