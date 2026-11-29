import { Easing, interpolate } from 'remotion';
import { VIDEO } from '../theme';

/** One motion language for the whole film: quick to arrive, slow to settle. */
export const ease = {
	out: Easing.bezier(0.16, 1, 0.3, 1),
	inOut: Easing.bezier(0.65, 0, 0.35, 1),
	in: Easing.bezier(0.55, 0, 0.75, 0.1),
	soft: Easing.bezier(0.33, 1, 0.68, 1)
} as const;

/** Seconds to frames. */
export const s = (seconds: number) => Math.round(seconds * VIDEO.fps);

/** 0 → 1 between start and start + duration (frames), eased and clamped. */
export function progress(
	frame: number,
	start: number,
	duration: number,
	easing: (t: number) => number = ease.out
) {
	return interpolate(frame, [start, start + duration], [0, 1], {
		extrapolateLeft: 'clamp',
		extrapolateRight: 'clamp',
		easing
	});
}

/** In, hold, out: 0 → 1 → 0. */
export function presence(
	frame: number,
	start: number,
	inDuration: number,
	end: number,
	outDuration: number
) {
	return progress(frame, start, inDuration) * (1 - progress(frame, end - outDuration, outDuration, ease.in));
}

export const mix = (from: number, to: number, t: number) => from + (to - from) * t;

/**
 * The two projection axes of the Registerfaltung (assets/brand/register/README.md): the long
 * edge of every entry runs along (1, -0.4), the fold along (1, 0.45). Motion that follows them
 * ties every transition to the mark.
 */
const unit = (x: number, y: number) => {
	const length = Math.hypot(x, y);
	return { x: x / length, y: y / length };
};
export const AXIS = { entry: unit(1, -0.4), fold: unit(1, 0.45) } as const;

/** Slope angle of an entry's long edge in degrees (about −21.8°). */
export const ENTRY_ANGLE = (Math.atan2(-0.4, 1) * 180) / Math.PI;
