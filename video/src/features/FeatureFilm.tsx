import React from 'react';
import { AbsoluteFill, Sequence } from 'remotion';
import { FoldWipe, Shot } from '../components/Transitions';
import { color, fontFamily } from '../theme';
import { Intro, Outro } from './Bookends';
import { Chapter } from './Chapter';
import { chapters } from './chapters';

// The feature film: an opening with the contents, fifteen chapters that each show one feature
// in the app, and the close. Chapters pass along the entry axis of the mark like the scenes of
// the introduction film, overlapping by the length of that move.

const MOVE = 40;
const INTRO = 420;
const OUTRO = 420;

const starts = chapters.reduce<number[]>((list, _chapter, i) => {
	list.push(i === 0 ? INTRO - MOVE : list[i - 1] + chapters[i - 1].duration - MOVE);
	return list;
}, []);
const lastEnd = starts[starts.length - 1] + chapters[chapters.length - 1].duration;
const OUTRO_FROM = lastEnd - 20;

export const FEATURE_DURATION = OUTRO_FROM + OUTRO;
/** First frame of every chapter, for reviewing single frames. */
export const FEATURE_STARTS = starts;

const pan = { frames: MOVE };

export const FeatureFilm: React.FC = () => (
	<AbsoluteFill style={{ background: color.paper, fontFamily, color: color.ink }}>
		<Shot from={0} duration={INTRO} exit={pan} name="Inhalt">
			<Intro names={chapters.map((chapter) => chapter.name)} />
		</Shot>
		{chapters.map(({ name, duration, ...chapter }, i) => (
			<Shot key={name} from={starts[i]} duration={duration} enter={pan} exit={i < chapters.length - 1 ? pan : null} name={name}>
				<Chapter index={i + 1} total={chapters.length} {...chapter} />
			</Shot>
		))}
		<Sequence from={OUTRO_FROM} durationInFrames={OUTRO} name="Abschluss">
			<Outro />
		</Sequence>
		<FoldWipe from={OUTRO_FROM - 40} cover={40} uncover={44} fill={color.night} />
	</AbsoluteFill>
);
