// Composes the film's music and writes it to public/score.wav. Everything is synthesised here,
// so the music is the project's own and renders the same on every machine. Times are in seconds
// and follow src/timeline.ts.
//
// A felt piano over a quiet string pad, nothing else: D major, a calm quarter-note pulse of
// 120 bpm, one chord every two bars. A few single notes over the pile of paper resolve when the
// mark is complete (4.5 s); the left hand joins with the bank scene; the modules and the
// assistant thin out; the dark part pulses in low octaves; the lockup ends on the full chord.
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

/**
 * A felt piano. Each note has two or three slightly detuned strings, stretched partials whose
 * high ones die first, a two-stage decay (the prompt sound and the long aftersound), a soft
 * hammer and a damper at the end. Velocity sets loudness and how much high partials come through.
 */
function piano(note, { length = 3, velocity = 0.5 } = {}) {
	const f = midi(note);
	const ring = Math.min(9, 5.5 * Math.sqrt(261.6 / f));
	const total = Math.min(length, ring) + 0.35;
	const out = new Float32Array(Math.round(total * RATE));
	const strings = f < 110 ? [0] : f < 250 ? [-0.6, 0.6] : [-0.9, 0, 0.8];
	const inharmonicity = 0.00025 * (f / 261.6) ** 0.6;
	const tone = 0.22 + 0.5 * velocity;
	for (let k = 1; k <= 18; k++) {
		const partial = f * k * Math.sqrt(1 + inharmonicity * k * k);
		if (partial > 9000) break;
		const amplitude = (1 / k ** 1.15) * Math.exp(-(k - 1) * (1 - tone) * 0.55) * (k === 1 ? 0.85 : 1);
		const tau = ring / (1 + 0.45 * (k - 1));
		for (const cents of strings) {
			const w = (2 * Math.PI * partial * 2 ** (cents / 1200)) / RATE;
			const c = Math.cos(w);
			const s = Math.sin(w);
			let re = Math.cos(random() * Math.PI * 2);
			let im = Math.sin(Math.acos(re));
			const a = amplitude / strings.length;
			const fast = Math.exp(-1 / (0.22 * tau * RATE));
			const slow = Math.exp(-1 / (tau * RATE));
			let e1 = 0.65;
			let e2 = 0.35;
			for (let i = 0; i < out.length; i++) {
				out[i] += a * (e1 + e2) * re;
				const nextRe = re * c - im * s;
				im = re * s + im * c;
				re = nextRe;
				e1 *= fast;
				e2 *= slow;
			}
		}
	}
	// The felt hammer: a few milliseconds of soft, low noise.
	for (let i = 0; i < 0.012 * RATE; i++) out[i] += 0.05 * velocity * noise() * Math.exp(-i / (0.003 * RATE));
	filter(out, 'low', 900 + 3800 * velocity, 0.6);
	const end = Math.min(length, ring);
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		const attack = Math.min(1, t / 0.004);
		const damper = t < end ? 1 : Math.exp(-(t - end) / 0.09);
		out[i] *= velocity * attack * damper;
	}
	return out;
}

/** A soft string pad: detuned voices with a slow vibrato, filtered warm, long attack and release. */
function pad(notes, length, { attack = 2, release = 2.5, brightness = 0.25 } = {}) {
	const out = new Float32Array(Math.round((length + release) * RATE));
	for (const note of notes) {
		const base = midi(typeof note === 'string' ? n(note) : note);
		for (const detune of [-0.004, 0.0035]) {
			const rate = 4.4 + random();
			const offset = random() * 6;
			for (let k = 1; k <= 7; k++) {
				const amplitude = (1 / k) * Math.exp(-(k - 1) * (1 - brightness) * 1.2);
				let phase = random() * Math.PI * 2;
				for (let i = 0; i < out.length; i++) {
					const t = i / RATE;
					const vibrato = 1 + 0.0016 * Math.sin(2 * Math.PI * rate * t + offset);
					phase += (2 * Math.PI * base * (1 + detune) * k * vibrato) / RATE;
					out[i] += amplitude * Math.sin(phase);
				}
			}
		}
	}
	filter(out, 'low', 600 + 2400 * brightness, 0.5);
	const scale = 1 / (notes.length * 2);
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		const rise = Math.min(1, t / attack);
		const fall = t > length ? Math.max(0, 1 - (t - length) / release) : 1;
		out[i] *= scale * rise * rise * fall;
	}
	return out;
}

/** A low sine that swells and fades, felt more than heard, under the cut into the dark part. */
function swell(note, length, peak) {
	const f = midi(n(note));
	const out = new Float32Array(Math.round(length * RATE));
	for (let i = 0; i < out.length; i++) {
		const x = i / out.length;
		const env = x < peak ? Math.sin((Math.PI / 2) * (x / peak)) : Math.cos((Math.PI / 2) * ((x - peak) / (1 - peak)));
		out[i] = env * Math.sin((2 * Math.PI * f * i) / RATE);
	}
	return out;
}

// ---------- playing ----------

/** Plays a piano note with a little human looseness in time and touch. */
function play(name, t, velocity, { length = 3, pan = 0, send = 0.45, gain = 0.5 } = {}) {
	const loose = (random() - 0.5) * 0.016;
	const touch = velocity * (0.92 + 0.16 * random());
	add(piano(n(name), { length, velocity: touch }), t + loose, { gain, pan, send });
}
/** A chord, rolled a little from the bottom, panned from left (low) to right (high). */
function chord(names, t, velocity, { length = 4, roll = 0.018, gain = 0.5 } = {}) {
	names.forEach((name, i) => {
		const pan = names.length > 1 ? -0.35 + (0.7 * i) / (names.length - 1) : 0;
		play(name, t + i * roll, velocity * (i === names.length - 1 ? 1.08 : 1), { length, pan, gain });
	});
}

// ---------- the score ----------
// D major. The pulse is a quarter note of 0.5 s (120 bpm), felt as a slow half-time.
const bar = (k, beat = 0) => START + k * BAR + beat * BEAT;

const HARMONY = [
	{ left: ['D2', 'A2'], right: ['F#3', 'A3', 'C#4', 'E4'], line: ['F#4', 'A4', 'E5', 'A4', 'F#4', 'A4', 'D5', 'A4'], top: 'A5', pad: ['D3', 'A3', 'F#4'] },
	{ left: ['B1', 'F#2'], right: ['D3', 'A3', 'C#4', 'F#4'], line: ['D4', 'F#4', 'C#5', 'F#4', 'D4', 'F#4', 'B4', 'F#4'], top: 'F#5', pad: ['B2', 'F#3', 'D4'] },
	{ left: ['G1', 'D2'], right: ['B2', 'F#3', 'A3', 'D4'], line: ['B3', 'D4', 'A4', 'D4', 'B3', 'D4', 'F#4', 'D4'], top: 'D5', pad: ['G2', 'D3', 'B3'] },
	{ left: ['A1', 'E2'], right: ['D3', 'E3', 'A3', 'C#4'], line: ['C#4', 'E4', 'A4', 'E4', 'D4', 'E4', 'B4', 'E4'], top: 'E5', pad: ['A2', 'E3', 'C#4'] }
];

// 1. The pile of paper (0–4.5 s): a low pad and a few single notes, a suspension (G) that
//    resolves into F# when the mark is complete.
add(pad(['D2', 'A2', 'E3'], 3.6, { attack: 2.4, release: 2, brightness: 0.15 }), 0, { gain: 0.5, send: 0.5 });
play('A4', at(40), 0.32, { length: 3, pan: 0.15 });
play('E4', at(40) + 1.0, 0.26, { length: 3, pan: -0.1 });
play('B4', at(40) + 2.0, 0.28, { length: 3, pan: 0.2 });
play('G4', at(186), 0.3, { length: 2, pan: 0 }); // the papers fold

// 2. From the mark to the cut into the dark part: one chord every two bars, a quiet line in
//    quarter notes over it, the left hand joining with the bank scene.
const GROOVE_BARS = Math.round((CUT.principles - START) / BAR); // 20 bars, 4.5 s → 44.5 s
for (let k = 0; k < GROOVE_BARS; k += 2) {
	const h = HARMONY[(k / 2) % 4];
	const t = bar(k);
	const section = t < CUT.bank - 0.3 ? 'a' : t < CUT.modules - 0.3 ? 'b' : 'c';
	const strength = section === 'a' ? 0.4 : section === 'b' ? 0.46 : 0.36;

	chord([...h.left, ...h.right], t, strength, { length: 3.9 });
	add(pad(h.pad, 2 * BAR - 0.3, { attack: 1.6, release: 2.2, brightness: section === 'b' ? 0.3 : 0.22 }), t, {
		gain: section === 'c' ? 0.34 : 0.22,
		send: 0.5
	});

	// The line: from the second bar on, quarter notes, softer off the beat. In the break only the
	// first note of each half bar.
	h.line.forEach((name, step) => {
		if (k === 0 && step < 4) return;
		if (section === 'c' && step % 4 !== 0) return;
		const velocity = (step % 2 === 0 ? 0.3 : 0.22) + (section === 'b' ? 0.04 : 0);
		play(name, t + step * BEAT, velocity, { length: 1.4, pan: 0.25 });
	});

	// The left hand: the root again on beat three, and on every half bar in the bank and money part.
	if (section === 'b') {
		play(h.left[0], t + 2 * BEAT, 0.34, { length: 1.8, pan: -0.3 });
		play(h.left[0], t + 4 * BEAT, 0.36, { length: 1.8, pan: -0.3 });
		play(h.left[1], t + 6 * BEAT, 0.3, { length: 1.8, pan: -0.25 });
	}
	// A long high note on each change from the bank scene on, and in the break.
	if (section !== 'a') play(h.top, t + 0.02, 0.24, { length: 3.6, pan: 0.35 });
}
// The yellow block in the lockup and the question to the assistant: one high note each.
play('F#5', at(270 + 62), 0.26, { length: 2.4, pan: 0.3 });
play('A5', CUT.assistant + 0.7, 0.22, { length: 2.4, pan: 0.3 });
// The break swells into the dark part.
add(pad(['A2', 'E3', 'A3', 'C#4'], CUT.principles - CUT.wipe + 1.2, { attack: 2.4, release: 0.4, brightness: 0.35 }), CUT.wipe - 1.2, {
	gain: 0.32,
	send: 0.5
});

// 3. The dark part (44.5–51.2 s): one chord a bar, lower, with the left hand pulsing in octaves.
const DARK = [HARMONY[1], HARMONY[2], HARMONY[0], HARMONY[3]];
add(swell('D1', 3.2, 0.12), CUT.principles - 0.1, { gain: 0.5, send: 0.1 });
const DARK_BARS = Math.round((CUT.end + 0.5 - CUT.principles) / BAR);
for (let k = 0; k < DARK_BARS; k++) {
	const h = DARK[k % 4];
	const t = CUT.principles + k * BAR;
	chord(h.right, t, 0.42, { length: 1.95 });
	add(pad(h.pad.map((name) => n(name) - 12), BAR - 0.2, { attack: 0.8, release: 1.4, brightness: 0.18 }), t, { gain: 0.3, send: 0.45 });
	for (let beat = 0; beat < 4; beat++) {
		const accent = beat === 0 ? 0.48 : 0.34;
		play(h.left[0], t + beat * BEAT, accent, { length: 0.45, pan: -0.3, send: 0.3 });
		play(h.left[0].replace(/\d/, (d) => String(Number(d) + 1)), t + beat * BEAT + 0.006, accent * 0.8, { length: 0.45, pan: -0.15, send: 0.3 });
	}
	if (k % 2 === 1) play(h.top.replace(/\d/, (d) => String(Number(d) - 1)), t + BEAT, 0.28, { length: 1.4, pan: 0.3 });
}
play('D5', CUT.price, 0.26, { length: 2, pan: 0.25 }); // „5 € im Monat“

// 4. The ending: the chord of the opening, now complete, under the lockup, and a long tail.
chord(['D2', 'A2', 'F#3', 'A3', 'C#4', 'E4', 'A4'], CUT.lockup, 0.46, { length: 4.5, roll: 0.03 });
play('F#5', CUT.lockup + 0.9, 0.22, { length: 3.2, pan: 0.3 });
add(pad(['D3', 'A3', 'F#4', 'C#5'], 2.8, { attack: 1, release: 1.4, brightness: 0.22 }), CUT.lockup, { gain: 0.24, send: 0.5 });

// ---------- reverb (Freeverb) ----------
function freeverb(input, offset) {
	const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((d) => {
		const size = Math.round(((d + offset) * RATE) / 44100);
		return { buffer: new Float32Array(size), index: 0, store: 0 };
	});
	const allpasses = [556, 441, 341, 225].map((d) => ({ buffer: new Float32Array(Math.round(((d + offset) * RATE) / 44100)), index: 0 }));
	const feedback = 0.88;
	const damp = 0.45;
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
