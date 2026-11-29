import React from 'react';
import { brand } from '../generated/brand';
import { AXIS } from '../lib/motion';
import { color } from '../theme';

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/**
 * Progress of one entry of the Registerfaltung: the spine and fold first, then the middle and
 * the lower entry, each sliding into the fold along the entry axis.
 */
export function entryProgress(t: number, index: number) {
	return clamp01((t - index * 0.2) / 0.6);
}

type MarkProps = {
	/** Height in pixels of the 96-unit artboard. */
	size: number;
	fill?: string;
	/** 0 → 1 builds the mark entry by entry; 1 shows it whole. */
	build?: number;
	/** Distance in artboard units the entries travel while building. */
	travel?: number;
	style?: React.CSSProperties;
};

/** The Registerfaltung on its own, from assets/brand/register/. */
export const Mark: React.FC<MarkProps> = ({ size, fill = color.ink, build = 1, travel = 26, style }) => (
	<svg width={size} height={size} viewBox="0 0 96 96" style={{ display: 'block', overflow: 'visible', ...style }}>
		<g fill={fill} transform={brand.markTransform}>
			{brand.mark.map((entry, index) => {
				const t = entryProgress(build, index);
				const eased = 1 - Math.pow(1 - t, 4);
				const offset = (1 - eased) * travel;
				return (
					<path
						key={entry.id}
						d={entry.d}
						opacity={t > 0 ? Math.min(1, t * 3) : 0}
						transform={`translate(${AXIS.entry.x * offset} ${AXIS.entry.y * offset})`}
					/>
				);
			})}
		</g>
	</svg>
);

type LockupProps = {
	height: number;
	/** 'light': black on white. 'dark': white on black; "kartei" stays black on the yellow block. */
	tone?: 'light' | 'dark';
	build?: number;
	/** 0 → 1 slides the word out from behind the mark. */
	word?: number;
	/** 0 → 1 sweeps the yellow block behind "kartei". */
	highlight?: number;
};

/** Mark and wordmark with the yellow block, the signature of the website (lockup-highlight.svg). */
export const Lockup: React.FC<LockupProps> = ({ height, tone = 'light', build = 1, word = 1, highlight = 1 }) => {
	const [, , width, artHeight] = brand.viewBox.split(' ').map(Number);
	const ink = tone === 'light' ? color.ink : color.paper;
	const wordShift = (1 - word) * -60;
	const block = brand.highlight;
	// "kartei" appears together with its block, so it never shows black on black.
	const karteiVisible = Math.min(1, highlight * 2.5);
	return (
		<svg width={(height * width) / artHeight} height={height} viewBox={brand.viewBox} style={{ display: 'block', overflow: 'visible' }}>
			<defs>
				<clipPath id={`word-clip-${tone}`}>
					<rect x={100} y={-20} width={width} height={artHeight + 40} />
				</clipPath>
			</defs>
			<g clipPath={`url(#word-clip-${tone})`}>
				<g transform={`translate(${wordShift} 0)`} opacity={word > 0 ? 1 : 0}>
					<rect
						x={block.x}
						y={block.y}
						width={block.width * highlight}
						height={block.height}
						fill={color.highlight}
					/>
					<path d={brand.words[0].d} transform={brand.words[0].transform} fill={ink} />
					<path
						d={brand.words[1].d}
						transform={brand.words[1].transform}
						fill={tone === 'light' ? color.ink : '#000'}
						opacity={tone === 'light' ? 1 : karteiVisible}
					/>
				</g>
			</g>
			<g fill={ink} transform={brand.markTransform}>
				{brand.mark.map((entry, index) => {
					const t = entryProgress(build, index);
					const eased = 1 - Math.pow(1 - t, 4);
					const offset = (1 - eased) * 26;
					return (
						<path
							key={entry.id}
							d={entry.d}
							opacity={t > 0 ? Math.min(1, t * 3) : 0}
							transform={`translate(${AXIS.entry.x * offset} ${AXIS.entry.y * offset})`}
						/>
					);
				})}
			</g>
		</svg>
	);
};
