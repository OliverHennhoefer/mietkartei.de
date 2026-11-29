import React from 'react';
import { Composition } from 'remotion';
import { Film } from './Film';
import { DURATION } from './timeline';
import { VIDEO } from './theme';
import './fonts';

export const Root: React.FC = () => (
	<Composition
		id="Einfuehrungsfilm"
		component={Film}
		durationInFrames={DURATION}
		fps={VIDEO.fps}
		width={VIDEO.width}
		height={VIDEO.height}
	/>
);
