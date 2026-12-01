import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Lockup, Mark } from '../components/Brand';
import { Headline, Marker, Reveal } from '../components/Type';
import { ease, progress } from '../lib/motion';
import { color } from '../theme';

/** The opening: the mark, the promise of the film and its contents as the tabs of a card index. */
export const Intro: React.FC<{ names: string[] }> = ({ names }) => {
	const frame = useCurrentFrame();
	const rows = Math.ceil(names.length / 3);
	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: 160, top: 150 }}>
				<Mark size={92} build={progress(frame, 6, 60, ease.out)} />
			</div>
			<div style={{ position: 'absolute', left: 160, top: 290 }}>
				<Headline lines={[<>Was <Marker at={96}>mietkartei</Marker> kann.</>]} at={30} size={104} />
				<div style={{ fontSize: 30, color: color.muted, marginTop: 22 }}>
					<Reveal at={58}>Fünfzehn Funktionen, jede an den Demodaten gezeigt.</Reveal>
				</div>
			</div>
			<div
				style={{
					position: 'absolute',
					left: 160,
					top: 600,
					display: 'grid',
					gridTemplateColumns: 'repeat(3, 520px)',
					gridTemplateRows: `repeat(${rows}, 56px)`,
					gridAutoFlow: 'column'
				}}
			>
				{names.map((name, i) => {
					const t = progress(frame, 110 + i * 7, 30);
					return (
						<div
							key={name}
							style={{
								display: 'flex',
								alignItems: 'baseline',
								gap: 18,
								borderTop: `1px solid ${color.line}`,
								paddingTop: 12,
								fontSize: 26,
								opacity: t,
								transform: `translateY(${(1 - t) * 14}px)`
							}}
						>
							<span style={{ width: 34, fontSize: 18, color: color.faint, fontVariantNumeric: 'tabular-nums' }}>{String(i + 1).padStart(2, '0')}</span>
							<span>{name}</span>
						</div>
					);
				})}
			</div>
		</AbsoluteFill>
	);
};

/** The close, on the dark ground of the brand: name, line, price and the way in. */
export const Outro: React.FC = () => {
	const frame = useCurrentFrame();
	return (
		<AbsoluteFill style={{ background: color.night, color: color.paper }}>
			<div style={{ position: 'absolute', left: 0, right: 0, top: 250, display: 'flex', justifyContent: 'center' }}>
				<Lockup
					height={140}
					tone="dark"
					build={progress(frame, 20, 54, ease.out)}
					word={progress(frame, 34, 44, ease.out)}
					highlight={progress(frame, 70, 30, ease.inOut)}
				/>
			</div>
			<div style={{ position: 'absolute', left: 0, right: 0, top: 460, textAlign: 'center', fontSize: 40, fontWeight: 500, letterSpacing: '-0.025em' }}>
				<Reveal at={96}>Die Hausverwaltung von Vermietern für Vermieter.</Reveal>
			</div>
			<div style={{ position: 'absolute', left: 0, right: 0, top: 540, textAlign: 'center', fontSize: 26, color: color.nightMuted }}>
				<Reveal at={116}>Open Source. Gehostet 5 € im Monat, egal wie viele Wohnungen. Selbst betrieben kostenlos.</Reveal>
			</div>
			<div style={{ position: 'absolute', left: 0, right: 0, top: 760, textAlign: 'center' }}>
				<div style={{ fontSize: 44, fontWeight: 600, letterSpacing: '-0.03em' }}>
					<Reveal at={140}>mietkartei.de</Reveal>
				</div>
				<div style={{ fontSize: 28, color: color.nightMuted, marginTop: 10 }}>
					<Reveal at={152}>Demo ausprobieren. Ohne Anmeldung.</Reveal>
				</div>
			</div>
		</AbsoluteFill>
	);
};
