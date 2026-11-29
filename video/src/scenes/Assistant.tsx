import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Mark } from '../components/Brand';
import { Icon } from '../components/Icon';
import { Headline, Reveal } from '../components/Type';
import { berger } from '../data';
import { euro } from '../lib/format';
import { progress } from '../lib/motion';
import { color, shadow } from '../theme';

// 00:41 KI-Assistenten. Optional and on the landlord's terms: the access is granted with read
// rights only, then a plain question gets a plain answer from the same data the film has shown.
// The chat is drawn neutrally; it is not the interface of either assistant.

const QUESTION = 'Wer ist mit der Miete im Rückstand?';
const ANSWER = `Ein Mietvertrag ist im Rückstand: ${berger.tenant}, Wohnung 1. OG in der Lindenstraße 12. Offen sind ${euro(-berger.balance)} seit September 2026, die Frist aus der Mahnung vom 14.10. ist abgelaufen.`;

export const Assistant: React.FC = () => {
	const frame = useCurrentFrame();
	const grant = progress(frame, 30, 36);
	const chat = progress(frame, 96, 36);
	const ask = progress(frame, 108, 28);
	const tool = progress(frame, 140, 20);
	const typed = Math.round(progress(frame, 160, 110, (t) => t) * ANSWER.length);

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: 120, top: 84, width: 720 }}>
				<Headline lines={['Auf Wunsch mit', 'Claude oder ChatGPT.']} at={20} size={72} />
				<div style={{ fontSize: 26, color: color.muted, marginTop: 26, lineHeight: 1.45 }}>
					<Reveal at={44}>Die Anbindung ist freiwillig.</Reveal>
					<Reveal at={50}>Du bestimmst, ob der Assistent nur liest</Reveal>
					<Reveal at={56}>oder auch etwas eintragen darf.</Reveal>
				</div>
			</div>

			<div
				style={{
					position: 'absolute',
					left: 120,
					top: 470,
					width: 640,
					padding: '22px 26px',
					background: color.paper,
					border: `1px solid ${color.line}`,
					borderRadius: 14,
					boxShadow: shadow.raised,
					opacity: grant,
					transform: `translateY(${(1 - grant) * 30}px)`
				}}
			>
				<div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 19, fontWeight: 600, marginBottom: 16 }}>
					<Mark size={30} />
					Zugriff für deinen Assistenten
				</div>
				{[
					['Nur lesen', 'Fragen zu Mieten, Kosten, Fristen und Auswertung'],
					['Lesen und schreiben', 'auch Zahlungen, Belege oder Zählerstände eintragen']
				].map(([label, detail], index) => (
					<div key={label} style={{ display: 'flex', gap: 14, padding: '12px 0', borderTop: `1px solid ${color.line}` }}>
						<span style={{ width: 22, height: 22, borderRadius: 11, border: `1.5px solid ${color.ink}`, display: 'grid', placeItems: 'center', flex: 'none', marginTop: 2 }}>
							{index === 0 ? <span style={{ width: 11, height: 11, borderRadius: 6, background: color.ink }} /> : null}
						</span>
						<span>
							<span style={{ display: 'block', fontSize: 19, fontWeight: index === 0 ? 600 : 400 }}>{label}</span>
							<span style={{ display: 'block', fontSize: 16, color: color.muted }}>{detail}</span>
						</span>
					</div>
				))}
			</div>

			<div
				style={{
					position: 'absolute',
					left: 920,
					top: 200,
					width: 880,
					height: 600,
					background: color.subtle,
					border: `1px solid ${color.line}`,
					borderRadius: 18,
					boxShadow: shadow.lifted,
					opacity: chat,
					transform: `translateY(${(1 - chat) * 40}px)`,
					padding: 40,
					display: 'flex',
					flexDirection: 'column',
					gap: 26
				}}
			>
				<div
					style={{
						alignSelf: 'flex-end',
						maxWidth: 560,
						padding: '16px 22px',
						background: color.paper,
						border: `1px solid ${color.line}`,
						borderRadius: 16,
						fontSize: 26,
						opacity: ask,
						transform: `translateY(${(1 - ask) * 16}px)`
					}}
				>
					{QUESTION}
				</div>
				<div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 18, color: color.muted, opacity: tool }}>
					<Mark size={22} fill={color.muted} />
					mietkartei · Mietkonto gelesen
					<span style={{ marginLeft: 6, padding: '2px 10px', borderRadius: 999, border: `1px solid ${color.line}`, fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
						<Icon name="eye" size={14} /> nur lesen
					</span>
				</div>
				<div style={{ fontSize: 28, lineHeight: 1.5, color: color.ink, letterSpacing: '-0.01em' }}>
					{ANSWER.slice(0, typed)}
					{typed > 0 && typed < ANSWER.length ? <span style={{ display: 'inline-block', width: 3, height: 30, background: color.ink, verticalAlign: -5, marginLeft: 2 }} /> : null}
				</div>
			</div>
		</AbsoluteFill>
	);
};
