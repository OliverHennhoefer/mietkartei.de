import React from 'react';
import { Composition } from 'remotion';
import { FeatureFilm, FEATURE_DURATION } from './features/FeatureFilm';
import { Film } from './Film';
import { DURATION } from './timeline';
import { VIDEO } from './theme';
import './fonts';

export const Root: React.FC = () => (
	<>
		<Composition
			id="Einfuehrungsfilm"
			component={Film}
			durationInFrames={DURATION}
			fps={VIDEO.fps}
			width={VIDEO.width}
			height={VIDEO.height}
		/>
		<Composition
			id="Funktionsfilm"
			component={FeatureFilm}
			durationInFrames={FEATURE_DURATION}
			fps={VIDEO.fps}
			width={VIDEO.width}
			height={VIDEO.height}
		/>
	</>
);
