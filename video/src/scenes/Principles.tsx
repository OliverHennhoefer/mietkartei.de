import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Reveal } from '../components/Type';
import { ease, progress } from '../lib/motion';
import { color } from '../theme';

// 00:45 Unabhängigkeit und Vertrauen. The picture empties; three principles, then the price,
// each stated once and large. Each principle has its proof underneath.

const principles = [
	['Open Source.', 'AGPL-3.0, der ganze Code liegt offen auf GitHub.'],
	['Deine Daten bleiben deine Daten.', 'Keine Werbung, kein Datengeschäft.'],
	['Keine Anbieterbindung.', 'Vollständiger Export, Datenübernahme per CSV.']
];

/** Where the yellow block behind "5 €" sits; the closing scene picks it up from here. */
export const PRICE_BLOCK = { x: 150, y: 250, width: 330, height: 206 };

const PRICE_OUT = 366;

export const Principles: React.FC = () => {
	const frame = useCurrentFrame();
	const block = progress(frame, 238, 30, ease.inOut);
	return (
		<AbsoluteFill style={{ background: color.night, color: color.paper }}>
			<div style={{ position: 'absolute', left: 160, top: 250 }}>
				{principles.map(([line, proof], index) => {
					const at = 26 + index * 62;
					const later = progress(frame, at + 62, 24);
					const dim = index < 2 ? later : 0;
					return (
						<div key={line} style={{ marginBottom: 34, opacity: 1 - dim * 0.62 }}>
							<div style={{ fontSize: 96, fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1.04 }}>
								<Reveal at={at} out={216 + index * 4}>
									{line}
								</Reveal>
							</div>
							<div style={{ fontSize: 26, color: color.nightMuted, marginTop: 10 }}>
								<Reveal at={at + 12} out={214 + index * 4} duration={30}>
									{proof}
								</Reveal>
							</div>
						</div>
					);
				})}
			</div>

			<div
				style={{
					position: 'absolute',
					left: PRICE_BLOCK.x,
					top: PRICE_BLOCK.y,
					width: PRICE_BLOCK.width * block,
					height: PRICE_BLOCK.height,
					background: color.highlight
				}}
			/>
			<div style={{ position: 'absolute', left: PRICE_BLOCK.x, top: PRICE_BLOCK.y, height: PRICE_BLOCK.height, display: 'flex', alignItems: 'center', fontSize: 176, fontWeight: 600, letterSpacing: '-0.05em', lineHeight: 1 }}>
				<div style={{ width: PRICE_BLOCK.width, textAlign: 'center', color: '#000' }}>
					<Reveal at={244} out={PRICE_OUT}>
						5 €
					</Reveal>
				</div>
				<div style={{ paddingLeft: 36, fontWeight: 500 }}>
					<Reveal at={250} out={PRICE_OUT}>
						im Monat.
					</Reveal>
				</div>
			</div>
			<div style={{ position: 'absolute', left: 160, top: 520, fontSize: 64, fontWeight: 500, letterSpacing: '-0.035em', lineHeight: 1.15 }}>
				<Reveal at={276} out={PRICE_OUT}>
					Egal, wie viele Wohnungen.
				</Reveal>
				<div style={{ color: color.nightMuted }}>
					<Reveal at={300} out={PRICE_OUT}>
						Selbst betrieben: kostenlos.
					</Reveal>
				</div>
			</div>
			<div style={{ position: 'absolute', left: 160, top: 740, fontSize: 24, color: color.nightMuted }}>
				<Reveal at={318} out={PRICE_OUT} duration={30}>
					Gehostet inkl. MwSt., monatlich kündbar oder 45 € im Jahr. Selbst betrieben mit allen Funktionen.
				</Reveal>
			</div>
		</AbsoluteFill>
	);
};
