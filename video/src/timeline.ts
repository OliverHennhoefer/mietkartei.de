// Where every scene sits in the film, in frames at 60 fps. Neighbouring scenes overlap by the
// length of the move that hands one over to the next.
export const MOVE = 40;

export const T = {
	problem: { from: 0, duration: 300 },
	app: { from: 270, duration: 330 },
	statement: { from: 570, duration: 630 },
	bank: { from: 1160, duration: 520 },
	finance: { from: 1640, duration: 480 },
	modules: { from: 2080, duration: 300 },
	assistant: { from: 2340, duration: 330 },
	principles: { from: 2670, duration: 420 },
	end: { from: 3070, duration: 260 }
} as const;

/** The fold wipe into the dark part of the film covers the screen at principles.from. */
export const WIPE = { from: T.principles.from - 40, cover: 40, uncover: 44 };

export const DURATION = T.end.from + T.end.duration;
