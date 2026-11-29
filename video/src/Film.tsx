import React from 'react';
import { AbsoluteFill, Audio, Sequence, staticFile } from 'remotion';
import { FoldWipe, Shot } from './components/Transitions';
import { AppIntro } from './scenes/AppIntro';
import { Assistant } from './scenes/Assistant';
import { Bank } from './scenes/Bank';
import { End } from './scenes/End';
import { Finance } from './scenes/Finance';
import { Modules } from './scenes/Modules';
import { Principles } from './scenes/Principles';
import { Problem } from './scenes/Problem';
import { Statement } from './scenes/Statement';
import { color, fontFamily } from './theme';
import { MOVE, T, WIPE } from './timeline';

const pan = { frames: MOVE };

/** The whole film: nine scenes on one timeline (timeline.ts). */
export const Film: React.FC = () => (
	<AbsoluteFill style={{ background: color.paper, fontFamily, color: color.ink }}>
		{/* The music, composed in code by scripts/score.mjs to the same timeline. */}
		<Audio src={staticFile('score.wav')} />
		<Sequence from={T.problem.from} durationInFrames={T.problem.duration} name="Problem">
			<Problem />
		</Sequence>
		<Sequence from={T.app.from} durationInFrames={T.app.duration} name="Anwendung">
			<AppIntro />
		</Sequence>
		<Shot from={T.statement.from} duration={T.statement.duration} exit={pan} name="Nebenkosten">
			<Statement />
		</Shot>
		<Shot from={T.bank.from} duration={T.bank.duration} enter={pan} exit={pan} name="Bank und Mietkonto">
			<Bank />
		</Shot>
		<Shot from={T.finance.from} duration={T.finance.duration} enter={pan} exit={pan} name="Finanzen">
			<Finance />
		</Shot>
		<Shot from={T.modules.from} duration={T.modules.duration} enter={pan} exit={pan} name="Funktionen">
			<Modules />
		</Shot>
		<Shot from={T.assistant.from} duration={T.assistant.duration} enter={pan} name="KI-Assistenten">
			<Assistant />
		</Shot>
		<Sequence from={T.principles.from} durationInFrames={T.principles.duration} name="Prinzipien">
			<Principles />
		</Sequence>
		<Sequence from={T.end.from} durationInFrames={T.end.duration} name="Abschluss">
			<End />
		</Sequence>
		<FoldWipe from={WIPE.from} cover={WIPE.cover} uncover={WIPE.uncover} fill={color.night} />
	</AbsoluteFill>
);
