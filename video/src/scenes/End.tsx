import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Lockup } from '../components/Brand';
import { Reveal } from '../components/Type';
import { brand } from '../generated/brand';
import { ease, mix, progress } from '../lib/motion';
import { color } from '../theme';
import { PRICE_BLOCK } from './Principles';

// 00:51 Markenabschluss. The yellow block of the price travels into the lockup and becomes the
// block behind "kartei"; the Registerfaltung folds in beside it. Then the name, the line and the
// way in, held long enough to read.

const HEIGHT = 150;

export const End: React.FC = () => {
	const frame = useCurrentFrame();
	const [, , artWidth, artHeight] = brand.viewBox.split(' ').map(Number);
	const scale = HEIGHT / artHeight;
	const left = 960 - (artWidth * scale) / 2;
	const top = 290;
	const target = {
		x: left + brand.highlight.x * scale,
		y: top + brand.highlight.y * scale,
		width: brand.highlight.width * scale,
		height: brand.highlight.height * scale
	};
	const move = progress(frame, 6, 50, ease.inOut);
	const settled = move >= 1;

	return (
		<AbsoluteFill style={{ background: color.night }}>
			{!settled ? (
				<div
					style={{
						position: 'absolute',
						left: mix(PRICE_BLOCK.x, target.x, move),
						top: mix(PRICE_BLOCK.y, target.y, move),
						width: mix(PRICE_BLOCK.width, target.width, move),
						height: mix(PRICE_BLOCK.height, target.height, move),
						background: color.highlight
					}}
				/>
			) : null}
			<div style={{ position: 'absolute', left, top }}>
				<Lockup height={HEIGHT} tone="dark" build={progress(frame, 34, 54, ease.out)} word={progress(frame, 44, 44, ease.out)} highlight={settled ? 1 : 0} />
			</div>
			<div style={{ position: 'absolute', left: 0, right: 0, top: 500, textAlign: 'center', fontSize: 40, fontWeight: 500, letterSpacing: '-0.025em', color: color.paper }}>
				<Reveal at={86}>Die Hausverwaltung von Vermietern für Vermieter.</Reveal>
			</div>
			<div style={{ position: 'absolute', left: 0, right: 0, top: 760, textAlign: 'center' }}>
				<div style={{ fontSize: 44, fontWeight: 600, letterSpacing: '-0.03em', color: color.paper }}>
					<Reveal at={112}>mietkartei.de</Reveal>
				</div>
				<div style={{ fontSize: 28, color: color.nightMuted, marginTop: 10 }}>
					<Reveal at={122}>Demo ausprobieren. Ohne Anmeldung.</Reveal>
				</div>
			</div>
		</AbsoluteFill>
	);
};
