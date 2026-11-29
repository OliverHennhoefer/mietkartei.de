// Composes the film's music and writes it to public/score.wav. Everything is synthesised here,
// from oscillators, plucked strings and filtered noise, so the music is the project's own and
// renders the same on every machine. Times are in seconds and follow src/timeline.ts.
//
// The palette comes from the film: index cards flicked like hi-hats, a plucked string for the
// figures, a soft piano for the chords, a low bass for the dark part. D major, 120 bpm, with
// the groove's downbeats starting where the mark is complete (4.5 s).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const RATE = 48000;
const LENGTH = 55.5;
const N = Math.ceil(LENGTH * RATE);
const BEAT = 0.5;
const BAR = 4 * BEAT;
const START = 4.5;
const FPS = 60;

// Scene changes of the film (src/timeline.ts), in seconds.
const at = (frame) => frame / FPS;
const CUT = {
	app: at(270),
	statement: at(570),
	bank: at(1160),
	finance: at(1640),
	modules: at(2080),
	assistant: at(2340),
	wipe: at(2630),
	principles: at(2670),
	price: at(2670 + 244),
	end: at(3070),
	lockup: at(3070 + 34)
};

// ---------- buses ----------
const dryL = new Float32Array(N);
const dryR = new Float32Array(N);
const sendL = new Float32Array(N);
const sendR = new Float32Array(N);

/** Adds a mono signal at time t with pan (-1..1), gain and reverb send. */
function add(signal, t, { gain = 1, pan = 0, send = 0.2 } = {}) {
	const start = Math.round(t * RATE);
	const left = gain * Math.cos(((pan + 1) * Math.PI) / 4);
	const right = gain * Math.sin(((pan + 1) * Math.PI) / 4);
	for (let i = 0; i < signal.length; i++) {
		const j = start + i;
		if (j < 0 || j >= N) continue;
		const v = signal[i];
		dryL[j] += v * left;
		dryR[j] += v * right;
		sendL[j] += v * left * send;
		sendR[j] += v * right * send;
	}
}

// ---------- helpers ----------
let seed = 20261129;
const random = () => {
	seed = (seed * 1664525 + 1013904223) >>> 0;
	return seed / 4294967296;
};
const noise = () => random() * 2 - 1;
const midi = (note) => 440 * 2 ** ((note - 69) / 12);
const NOTE = { C: 0, 'C#': 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, Bb: 10, B: 11 };
/** "F#4" → midi number */
const n = (name) => {
	const [, letter, octave] = /^([A-G][#b]?)(-?\d)$/.exec(name);
	return 12 * (Number(octave) + 1) + NOTE[letter];
};

/** A two-pole state-variable filter, run over a buffer in place. */
function filter(buffer, type, cutoff, q = 0.7) {
	let low = 0;
	let band = 0;
	for (let i = 0; i < buffer.length; i++) {
		const fc = typeof cutoff === 'function' ? cutoff(i / RATE) : cutoff;
		const f = 2 * Math.sin((Math.PI * Math.min(fc, RATE / 6)) / RATE);
		const high = buffer[i] - low - band / q;
		band += f * high;
		low += f * band;
		buffer[i] = type === 'low' ? low : type === 'high' ? high : band;
	}
	return buffer;
}

// ---------- instruments ----------

/** A plucked string (Karplus–Strong), bright and short like a kalimba. */
function pluck(note, { length = 1.6, brightness = 0.5, decay = 0.996 } = {}) {
	const frequency = midi(note);
	const period = Math.max(2, Math.round(RATE / frequency));
	const line = new Float32Array(period);
	for (let i = 0; i < period; i++) line[i] = noise();
	filter(line, 'low', 1500 + 6000 * brightness);
	const out = new Float32Array(Math.round(length * RATE));
	let index = 0;
	let previous = 0;
	for (let i = 0; i < out.length; i++) {
		const current = line[index];
		const next = decay * (0.5 * (current + previous));
		previous = current;
		line[index] = next;
		index = (index + 1) % period;
		// A short body resonance and a fade at the end.
		const fade = Math.min(1, (out.length - i) / (0.05 * RATE));
		out[i] = current * fade;
	}
	return out;
}

/** A soft piano: a few partials with their own decays, a felt-like attack and slight detune. */
function piano(note, { length = 3.5, velocity = 0.7 } = {}) {
	const f = midi(note);
	const out = new Float32Array(Math.round(length * RATE));
	const partials = [
		[1, 1, 1.4],
		[2, 0.42, 1.0],
		[3, 0.16, 0.7],
		[4, 0.08, 0.5],
		[5, 0.04, 0.35],
		[6, 0.02, 0.25]
	];
	const lift = 0.6 + 0.4 * velocity;
	for (const [k, amp, decay] of partials) {
		const inharmonic = k * (1 + 0.0004 * k * k);
		const phase = random() * Math.PI * 2;
		for (let i = 0; i < out.length; i++) {
			const t = i / RATE;
			const env = Math.exp(-t / (decay * (f < 200 ? 1.6 : 1))) * Math.min(1, t / 0.006);
			out[i] += amp * lift ** k * env * Math.sin(2 * Math.PI * f * inharmonic * t + phase);
		}
	}
	for (let i = 0; i < out.length; i++) out[i] *= velocity * Math.min(1, (out.length - i) / (0.2 * RATE));
	return out;
}

/** A pad of detuned, gently filtered additive voices with a slow attack and release. */
function pad(notes, length, { attack = 1.2, release = 1.5, brightness = 0.35 } = {}) {
	const out = new Float32Array(Math.round((length + release) * RATE));
	for (const note of notes) {
		for (const detune of [-0.006, 0, 0.0055]) {
			const f = midi(typeof note === 'string' ? n(note) : note) * (1 + detune);
			const phase = random() * Math.PI * 2;
			for (let k = 1; k <= 6; k++) {
				const amp = (1 / k) * Math.exp(-(k - 1) * (1 - brightness) * 1.1);
				const w = 2 * Math.PI * f * k;
				for (let i = 0; i < out.length; i++) out[i] += amp * Math.sin(w * (i / RATE) + phase * k);
			}
		}
	}
	const scale = 1 / (notes.length * 3);
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		const env = Math.min(1, t / attack) * (t > length ? Math.max(0, 1 - (t - length) / release) : 1);
		out[i] *= env * scale;
	}
	return out;
}

/** A round bass: sine with a touch of the second harmonic and soft saturation. */
function bass(note, length, { velocity = 0.8 } = {}) {
	const f = midi(note);
	const out = new Float32Array(Math.round((length + 0.08) * RATE));
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		const env = Math.min(1, t / 0.008) * Math.exp(-t / 1.2) * Math.min(1, (out.length - i) / (0.06 * RATE));
		const x = Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t);
		out[i] = velocity * env * Math.tanh(1.4 * x);
	}
	return out;
}

/** A soft kick: a sine falling from 110 to 48 Hz. */
function kick(velocity = 1) {
	const out = new Float32Array(Math.round(0.45 * RATE));
	let phase = 0;
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		const f = 48 + 62 * Math.exp(-t / 0.035);
		phase += (2 * Math.PI * f) / RATE;
		out[i] = velocity * Math.sin(phase) * Math.exp(-t / 0.16) * Math.min(1, t / 0.002);
	}
	return out;
}

/** An index card flicked: a short burst of band-passed noise with a click. */
function flick({ tone = 3800, length = 0.05, velocity = 1 } = {}) {
	const out = new Float32Array(Math.round(length * 2.5 * RATE));
	for (let i = 0; i < out.length; i++) out[i] = noise() * Math.exp(-i / (length * RATE * 0.35));
	filter(out, 'band', tone, 1.4);
	out[0] += 0.15;
	for (let i = 0; i < out.length; i++) out[i] *= velocity * 2.2;
	return out;
}

/** A card slapped on the table, the backbeat: a low thump under a wider burst of noise. */
function slap(velocity = 1) {
	const out = new Float32Array(Math.round(0.3 * RATE));
	const body = new Float32Array(out.length);
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		out[i] = noise() * Math.exp(-t / 0.045);
		body[i] = Math.sin(2 * Math.PI * 180 * t) * Math.exp(-t / 0.03);
	}
	filter(out, 'band', 1900, 0.9);
	for (let i = 0; i < out.length; i++) out[i] = velocity * (1.8 * out[i] + 0.5 * body[i]);
	return out;
}

/** A bell: two-operator FM with a long, clean decay. */
function bell(note, { length = 3, velocity = 0.6 } = {}) {
	const f = midi(note);
	const out = new Float32Array(Math.round(length * RATE));
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		const index = 2.2 * Math.exp(-t / 0.25);
		const modulator = Math.sin(2 * Math.PI * f * 3.5 * t);
		out[i] = velocity * Math.sin(2 * Math.PI * f * t + index * modulator) * Math.exp(-t / 0.9) * Math.min(1, t / 0.002);
	}
	return out;
}

/** Air moving along with a card: noise whose band rises and falls across the move. */
function whoosh(length, { peak = 0.6, from = 400, to = 5000, velocity = 1 } = {}) {
	const out = new Float32Array(Math.round(length * RATE));
	for (let i = 0; i < out.length; i++) out[i] = noise();
	filter(out, 'band', (t) => from * (to / from) ** Math.min(1, t / (length * peak)), 1.1);
	for (let i = 0; i < out.length; i++) {
		const x = i / out.length;
		const env = x < peak ? (x / peak) ** 2 : ((1 - x) / (1 - peak)) ** 1.5;
		out[i] *= velocity * env * 1.6;
	}
	return out;
}

/** A riser: filtered noise and a sine sweeping up into a downbeat. */
function riser(length, { velocity = 1 } = {}) {
	const out = new Float32Array(Math.round(length * RATE));
	for (let i = 0; i < out.length; i++) out[i] = noise();
	filter(out, 'band', (t) => 300 * 20 ** (t / length), 2);
	let phase = 0;
	for (let i = 0; i < out.length; i++) {
		const x = i / out.length;
		phase += (2 * Math.PI * (220 * 4 ** x)) / RATE;
		out[i] = velocity * x ** 2.2 * (0.9 * out[i] + 0.12 * Math.sin(phase));
	}
	return out;
}

/** A deep impact for the cut into the dark part. */
function boom(velocity = 1) {
	const out = new Float32Array(Math.round(2.6 * RATE));
	let phase = 0;
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		phase += (2 * Math.PI * (38 + 40 * Math.exp(-t / 0.08))) / RATE;
		out[i] = velocity * Math.sin(phase) * Math.exp(-t / 0.7) * Math.min(1, t / 0.003);
	}
	return out;
}

// ---------- the score ----------
const bar = (k, beat = 0) => START + k * BAR + beat * BEAT;

// Chords of the bright part, two bars each, and the same in a darker order for the dark part.
const CHORDS = [
	{ root: 'D2', piano: ['A3', 'D4', 'F#4', 'C#5', 'E5'], arp: ['D4', 'A4', 'C#5', 'E5', 'F#5', 'E5', 'C#5', 'A4'] },
	{ root: 'B1', piano: ['F#3', 'B3', 'D4', 'A4', 'C#5'], arp: ['B3', 'F#4', 'A4', 'C#5', 'D5', 'C#5', 'A4', 'F#4'] },
	{ root: 'G1', piano: ['D3', 'G3', 'B3', 'F#4', 'C#5'], arp: ['G3', 'D4', 'F#4', 'B4', 'C#5', 'B4', 'F#4', 'D4'] },
	{ root: 'A1', piano: ['E3', 'A3', 'B3', 'E4', 'F#4'], arp: ['A3', 'E4', 'F#4', 'B4', 'E5', 'B4', 'F#4', 'E4'] }
];
const chordAt = (k) => CHORDS[Math.floor(k / 2) % 4];

// 1. The pile of paper (0–4.5 s): a low drone, cards falling into place, a tension that resolves
//    when the mark is complete.
add(pad(['D2', 'A2', 'Eb3'], 3.4, { attack: 1.8, release: 1.4, brightness: 0.2 }), 0, { gain: 0.32, send: 0.4 });
for (const [time, tone, pan] of [
	[0.25, 4200, -0.5], [0.62, 3400, 0.4], [0.95, 4600, -0.2], [1.3, 3000, 0.6], [1.62, 3900, -0.6],
	[1.9, 4400, 0.2], [2.2, 3600, -0.3], [2.45, 4800, 0.5], [2.7, 3200, -0.5], [2.9, 4100, 0.3],
	[3.1, 3700, -0.1], [3.27, 4500, 0.4], [3.43, 3300, -0.4], [3.58, 4300, 0.1], [3.72, 3800, -0.2],
	[3.84, 4700, 0.3], [3.95, 3500, -0.3], [4.05, 4200, 0.2]
]) {
	add(flick({ tone, velocity: 0.55 }), time, { gain: 0.5, pan, send: 0.25 });
}
add(pluck(n('Eb5'), { length: 1.2, brightness: 0.3 }), at(40), { gain: 0.2, pan: 0.2, send: 0.5 });
add(pluck(n('D5'), { length: 1.6, brightness: 0.3 }), at(52), { gain: 0.18, pan: -0.2, send: 0.5 });
add(riser(1.6), START - 1.6, { gain: 0.22, send: 0.3 });

// 2. The groove: from the mark to the cut into the dark part.
const GROOVE_BARS = Math.round((CUT.principles - START) / BAR); // 20 bars, 4.5 s → 44.5 s
for (let k = 0; k < GROOVE_BARS; k++) {
	const chord = chordAt(k);
	const t = bar(k);
	const section = t < CUT.bank - 0.3 ? 'a' : t < CUT.modules - 0.3 ? 'b' : 'c';
	const firstOfChord = k % 2 === 0;

	// Piano: the chord on the first bar of each pair, a lighter echo on the second.
	if (firstOfChord) {
		chord.piano.forEach((note, i) =>
			add(piano(n(note), { length: 4.2, velocity: 0.42 }), t + i * 0.012, { gain: 0.26, pan: -0.25 + i * 0.12, send: 0.35 })
		);
	} else if (section !== 'c') {
		chord.piano.slice(2).forEach((note, i) =>
			add(piano(n(note), { length: 2.2, velocity: 0.28 }), t + BEAT * 1.5 + i * 0.015, { gain: 0.2, pan: 0.2 - i * 0.1, send: 0.35 })
		);
	}

	// Plucked figures in eighths: sparse at first, full from the second chord, thinned in the break.
	for (let step = 0; step < 8; step++) {
		const skip =
			(k === 0 && step % 2 === 1) ||
			(section === 'c' && step % 4 !== 0) ||
			(section === 'a' && k < 2 && step >= 6);
		if (skip) continue;
		const note = n(chord.arp[step]) + (section === 'b' && k % 4 >= 2 ? 12 : 0);
		const accent = step % 4 === 0 ? 1 : 0.7;
		add(pluck(note, { length: 1.1, brightness: 0.45 + 0.2 * accent }), t + step * (BEAT / 2), {
			gain: 0.17 * accent,
			pan: Math.sin(step * 1.3 + k) * 0.55,
			send: 0.3
		});
	}

	// Cards as hi-hats on the off-eighths, slaps on two and four from the bank scene on.
	for (let step = 0; step < 8; step++) {
		const off = step % 2 === 1;
		if (section === 'c' && !off) continue;
		add(flick({ tone: off ? 5200 : 4200, length: off ? 0.04 : 0.025, velocity: off ? 0.5 : 0.25 }), t + step * (BEAT / 2) + 0.008, {
			gain: section === 'c' ? 0.22 : 0.3,
			pan: off ? 0.35 : -0.35,
			send: 0.08
		});
	}
	if (section === 'b') {
		add(slap(0.5), bar(k, 1), { gain: 0.32, pan: -0.05, send: 0.18 });
		add(slap(0.55), bar(k, 3), { gain: 0.34, pan: 0.05, send: 0.18 });
	}

	// Kick on one and three once the app is up, a little push before each chord change.
	if (section !== 'c' && k >= 1) {
		add(kick(0.9), bar(k, 0), { gain: 0.55, send: 0 });
		add(kick(0.7), bar(k, 2), { gain: 0.45, send: 0 });
		if (!firstOfChord) add(kick(0.5), bar(k, 3.5), { gain: 0.35, send: 0 });
	}

	// Bass from the bank scene on: the root, syncopated.
	if (section === 'b') {
		const root = n(chord.root) + 12;
		for (const [beat, length, velocity] of [
			[0, 0.7, 0.9],
			[1.5, 0.35, 0.6],
			[2.5, 0.4, 0.7],
			[3.5, 0.4, 0.55]
		]) {
			add(bass(root, length, { velocity }), bar(k, beat), { gain: 0.4, send: 0.02 });
		}
	}

	// The break (modules, assistant): a pad holds the chord.
	if (section === 'c' && firstOfChord) {
		add(pad(chord.piano.map(n).map((m) => m - 12), BAR * 2 - 0.2, { attack: 0.8, release: 1.2, brightness: 0.3 }), t, { gain: 0.2, send: 0.45 });
	}
}

// Accents at the moments the picture asks for.
add(kick(1), START, { gain: 0.6, send: 0 });
add(bell(n('A5'), { velocity: 0.5 }), START, { gain: 0.18, pan: 0.15, send: 0.5 });
add(bell(n('F#6'), { length: 2, velocity: 0.4 }), at(270 + 62), { gain: 0.13, pan: 0.3, send: 0.5 }); // yellow block
add(bell(n('E6'), { length: 2, velocity: 0.35 }), CUT.assistant + 0.7, { gain: 0.12, pan: -0.3, send: 0.6 }); // the question
for (const [time, length, velocity] of [
	[CUT.statement - 0.75, 0.9, 0.9], // the dive into Betriebskosten
	[CUT.bank, at(40), 0.7],
	[CUT.finance, at(40), 0.7],
	[CUT.modules, at(40), 0.6],
	[CUT.assistant, at(40), 0.6],
	[CUT.end, at(40), 0.5]
]) {
	add(whoosh(length, { velocity }), time, { gain: 0.16, pan: 0.2, send: 0.25 });
}
add(riser(CUT.principles - CUT.wipe + 1.2), CUT.wipe - 1.2, { gain: 0.26, send: 0.3 });

// 3. The dark part (44.5–51.2 s): the same chords lower and fuller, in the darker order.
const DARK = [CHORDS[1], CHORDS[2], CHORDS[0], CHORDS[3]];
add(boom(1), CUT.principles, { gain: 0.5, send: 0.25 });
const DARK_BARS = Math.round((CUT.end + 0.5 - CUT.principles) / BAR);
for (let k = 0; k < DARK_BARS; k++) {
	const chord = DARK[Math.floor(k / 1) % 4];
	const t = CUT.principles + k * BAR;
	chord.piano.forEach((note, i) =>
		add(piano(n(note) - 12, { length: 2.6, velocity: 0.5 }), t + i * 0.01, { gain: 0.24, pan: -0.2 + i * 0.1, send: 0.3 })
	);
	add(kick(1), t, { gain: 0.42, send: 0 });
	add(kick(0.8), t + 2 * BEAT, { gain: 0.34, send: 0 });
	add(slap(0.6), t + BEAT, { gain: 0.26, send: 0.15 });
	add(slap(0.65), t + 3 * BEAT, { gain: 0.28, send: 0.15 });
	for (let step = 0; step < 8; step++) {
		add(flick({ tone: 5600, length: 0.035, velocity: step % 2 ? 0.55 : 0.3 }), t + step * (BEAT / 2) + 0.006, { gain: 0.3, pan: step % 2 ? 0.4 : -0.4, send: 0.06 });
		const note = n(chord.arp[step]);
		if (step % 2 === 0) add(pluck(note, { length: 0.9, brightness: 0.6 }), t + step * (BEAT / 2), { gain: 0.15, pan: Math.sin(step + k) * 0.5, send: 0.25 });
	}
	const root = n(chord.root);
	for (const [beat, length] of [[0, 0.9], [1.5, 0.4], [2.5, 0.9]]) {
		add(bass(root, length, { velocity: 1 }), t + beat * BEAT, { gain: 0.3, send: 0 });
	}
}
add(bell(n('D6'), { length: 2.2, velocity: 0.45 }), CUT.price, { gain: 0.14, pan: -0.2, send: 0.5 }); // „5 € im Monat“

// 4. The ending: the chord of the opening, now resolved, under the lockup; then a long tail.
const FINAL = ['D3', 'A3', 'D4', 'F#4', 'A4', 'C#5', 'E5'];
FINAL.forEach((note, i) => add(piano(n(note), { length: 4.5, velocity: 0.55 }), CUT.lockup + i * 0.018, { gain: 0.26, pan: -0.3 + i * 0.1, send: 0.45 }));
add(bass(n('D2'), 2.5, { velocity: 0.9 }), CUT.lockup, { gain: 0.4, send: 0.05 });
add(kick(1), CUT.lockup, { gain: 0.55, send: 0 });
add(bell(n('A5'), { length: 3.5, velocity: 0.5 }), CUT.lockup + 0.02, { gain: 0.18, pan: 0.2, send: 0.6 });
add(pad(['D3', 'A3', 'F#4', 'E5'], 2.6, { attack: 0.6, release: 1.4, brightness: 0.3 }), CUT.lockup, { gain: 0.16, send: 0.5 });
add(flick({ tone: 4200, velocity: 0.7 }), CUT.lockup + 0.9, { gain: 0.35, pan: 0.3, send: 0.4 }); // the last card

// ---------- reverb (Freeverb) ----------
function freeverb(input, offset) {
	const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((d) => {
		const size = Math.round(((d + offset) * RATE) / 44100);
		return { buffer: new Float32Array(size), index: 0, store: 0 };
	});
	const allpasses = [556, 441, 341, 225].map((d) => ({ buffer: new Float32Array(Math.round(((d + offset) * RATE) / 44100)), index: 0 }));
	const feedback = 0.86;
	const damp = 0.3;
	const out = new Float32Array(input.length);
	for (let i = 0; i < input.length; i++) {
		const x = input[i] * 0.015;
		let sum = 0;
		for (const c of combs) {
			const y = c.buffer[c.index];
			c.store = y * (1 - damp) + c.store * damp;
			c.buffer[c.index] = x + c.store * feedback;
			c.index = (c.index + 1) % c.buffer.length;
			sum += y;
		}
		for (const a of allpasses) {
			const b = a.buffer[a.index];
			a.buffer[a.index] = sum + b * 0.5;
			a.index = (a.index + 1) % a.buffer.length;
			sum = b - sum;
		}
		out[i] = sum;
	}
	return out;
}
const wetL = freeverb(sendL, 0);
const wetR = freeverb(sendR, 23);

// ---------- mix and write ----------
const left = new Float32Array(N);
const right = new Float32Array(N);
for (let i = 0; i < N; i++) {
	left[i] = dryL[i] + 3.2 * wetL[i];
	right[i] = dryR[i] + 3.2 * wetR[i];
}
// The film opens from silence and ends in it.
for (let i = 0; i < N; i++) {
	const t = i / RATE;
	const fade = Math.min(1, t / 0.02) * Math.min(1, (LENGTH - t) / 1.2);
	left[i] *= fade;
	right[i] *= fade;
}
// Loudness: the mean power of the louder 400 ms blocks is set to TARGET, and the soft clipper
// below catches the transients. About -16 LUFS, what the web and social platforms play at.
const TARGET = -17.5;
const block = Math.round(0.4 * RATE);
const powers = [];
for (let start = 0; start + block <= N; start += block / 4) {
	let sum = 0;
	for (let i = start; i < start + block; i++) sum += left[i] ** 2 + right[i] ** 2;
	powers.push(sum / (2 * block));
}
const loud = powers.filter((power) => 10 * Math.log10(power + 1e-12) > -70);
const mean = loud.reduce((a, b) => a + b, 0) / loud.length;
const gated = loud.filter((power) => power > mean / 10);
const level = 10 * Math.log10(gated.reduce((a, b) => a + b, 0) / gated.length);
const gain = 10 ** ((TARGET - level) / 20);

const data = Buffer.alloc(N * 4);
for (let i = 0; i < N; i++) {
	data.writeInt16LE(Math.round(Math.tanh(left[i] * gain) * 32767), i * 4);
	data.writeInt16LE(Math.round(Math.tanh(right[i] * gain) * 32767), i * 4 + 2);
}
const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + data.length, 4);
header.write('WAVE', 8);
header.write('fmt ', 12);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(2, 22);
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 4, 28);
header.writeUInt16LE(4, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(data.length, 40);

const output = path.resolve(import.meta.dirname, '../public/score.wav');
mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, Buffer.concat([header, data]));
console.log(`score: ${path.relative(process.cwd(), output)}, ${LENGTH} s, gain ${(20 * Math.log10(gain)).toFixed(1)} dB`);
