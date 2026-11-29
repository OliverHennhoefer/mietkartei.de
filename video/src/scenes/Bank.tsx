import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Button, Pill } from '../components/AppUI';
import { Icon } from '../components/Icon';
import { Headline, Marker, Reveal } from '../components/Type';
import { berger, bookings } from '../data';
import { euro } from '../lib/format';
import { ease, mix, progress } from '../lib/motion';
import { color, shadow } from '../theme';

// 00:21 Bankabgleich und Mietkonto. The November statement comes in. Confirmed rules book their
// transactions on import; the rest arrives as a suggestion that takes one click. What is left
// over is what matters: the rent that never came.

const PANEL = { x: 120, y: 360, width: 1680 };
const ROW_HEIGHT = 84;

export const Bank: React.FC = () => {
	const frame = useCurrentFrame();
	const toAccount = progress(frame, 262, 44, ease.inOut);

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: 120, top: 84 }}>
				<Headline lines={['Kontoauszüge zuordnen.']} at={36} out={258} size={72} />
				<div style={{ fontSize: 26, color: color.muted, marginTop: 18, lineHeight: 1.4 }}>
					<Reveal at={52} out={252}>
						Bestätigte Regeln buchen beim Import selbst. Alles andere kommt als Vorschlag.
					</Reveal>
				</div>
			</div>
			<div style={{ position: 'absolute', left: 120, top: 84 }}>
				<Headline
					lines={[
						'Offene Zahlungen',
						<>
							<Marker at={330}>sofort erkennen.</Marker>
						</>
					]}
					at={286}
					size={72}
				/>
			</div>

			<Statement frame={frame} leave={toAccount} />
			<Account frame={frame} />
		</AbsoluteFill>
	);
};

const Statement: React.FC<{ frame: number; leave: number }> = ({ frame, leave }) => (
	<div
		style={{
			position: 'absolute',
			left: PANEL.x,
			top: PANEL.y,
			width: PANEL.width,
			background: color.paper,
			border: `1px solid ${color.line}`,
			borderRadius: 14,
			boxShadow: shadow.raised,
			opacity: 1 - leave,
			transform: `translateY(${leave * -60}px)`
		}}
	>
		<div style={{ display: 'flex', justifyContent: 'space-between', padding: '18px 28px', borderBottom: `1px solid ${color.line}`, fontSize: 18 }}>
			<span style={{ fontWeight: 600 }}>Mietkonto Berliner Sparkasse</span>
			<span style={{ color: color.muted }}>Import · Umsätze November 2026</span>
		</div>
		{bookings.map((booking, index) => {
			const arrive = progress(frame, 4 + index * 6, 30);
			const isRule = booking.how === 'rule';
			const tag = progress(frame, isRule ? 70 + index * 12 : 120 + index * 12, 28);
			const click = isRule ? 0 : progress(frame, 176 + (index - 3) * 18, 10, ease.inOut);
			const done = isRule ? 1 : progress(frame, 184 + (index - 3) * 18, 16);
			return (
				<div
					key={booking.name + booking.date}
					style={{
						display: 'grid',
						gridTemplateColumns: '130px 1fr 170px 640px',
						alignItems: 'center',
						height: ROW_HEIGHT,
						padding: '0 28px',
						borderTop: index ? `1px solid ${color.line}` : undefined,
						opacity: arrive,
						transform: `translateX(${(1 - arrive) * 40}px)`
					}}
				>
					<span style={{ fontSize: 17, color: color.muted, fontVariantNumeric: 'tabular-nums' }}>{booking.date}</span>
					<span style={{ lineHeight: 1.3 }}>
						<span style={{ display: 'block', fontSize: 19, fontWeight: 600 }}>{booking.name}</span>
						<span style={{ display: 'block', fontSize: 16, color: color.muted }}>{booking.purpose}</span>
					</span>
					<span style={{ fontSize: 20, fontWeight: 600, textAlign: 'right', paddingRight: 36, fontVariantNumeric: 'tabular-nums', color: booking.amount < 0 ? color.danger : color.ink }}>
						{euro(booking.amount, { sign: 'always' })}
					</span>
					<span style={{ display: 'flex', alignItems: 'center', gap: 14, opacity: tag, transform: `translateX(${(1 - tag) * 16}px)` }}>
						{isRule || done > 0.5 ? (
							<Pill tone="solid" style={{ fontSize: 15, padding: '5px 12px' }}>
								<Icon name="check" size={15} strokeWidth={2.4} />
								{isRule ? 'Regel · gebucht' : 'Zugeordnet'}
							</Pill>
						) : (
							<Pill tone="outline" style={{ fontSize: 15, padding: '5px 12px', borderStyle: 'dashed', borderColor: '#bdbdbd' }}>
								Vorschlag
							</Pill>
						)}
						<span style={{ lineHeight: 1.3, flex: 1 }}>
							<span style={{ display: 'block', fontSize: 17, fontWeight: 500 }}>{booking.target}</span>
							{booking.reason ? (
								<span style={{ display: 'block', fontSize: 15, color: color.muted, opacity: 1 - done }}>Vorschlag: {booking.reason}</span>
							) : null}
						</span>
						{isRule ? null : (
							<span style={{ opacity: 1 - done }}>
								<Button primary pressed={click * (1 - done)}>
									Zuordnen
								</Button>
							</span>
						)}
					</span>
				</div>
			);
		})}
	</div>
);

const accountRows = [
	{ unit: 'Wohnung 1. OG · Lindenstraße 12', tenant: 'Lena Berger', saldo: berger.balance, since: berger.since, last: berger.lastPayment, note: berger.reminder },
	{ unit: 'Wohnung EG links · Lindenstraße 12', tenant: 'Armin Schmidt', saldo: 0, since: '–', last: '03.11.2026', note: '–' },
	{ unit: 'Wohnung EG rechts · Lindenstraße 12', tenant: 'Murat Yılmaz', saldo: 0, since: '–', last: '03.11.2026', note: '–' },
	{ unit: 'Wohnung 14 · Parkallee 8', tenant: 'Tomasz Nowak', saldo: 0, since: '–', last: '03.11.2026', note: '–' },
	{ unit: 'Wohnung 9 · Rosenheimer Straße 104', tenant: 'Julia Weber', saldo: 41.57, since: '–', last: '03.11.2026', note: '–' }
];

const Account: React.FC<{ frame: number }> = ({ frame }) => {
	const appear = progress(frame, 290, 40);
	const strip = progress(frame, 370, 40);
	const columns = '1.6fr 1fr 170px 1fr 160px 1.3fr';
	return (
		<div
			style={{
				position: 'absolute',
				left: PANEL.x,
				top: PANEL.y - 30,
				width: PANEL.width,
				opacity: appear,
				transform: `translateY(${(1 - appear) * 60}px)`
			}}
		>
			<div style={{ background: color.paper, border: `1px solid ${color.line}`, borderRadius: 14, boxShadow: shadow.raised, overflow: 'hidden' }}>
				<div style={{ display: 'grid', gridTemplateColumns: columns, padding: '14px 28px', fontSize: 15, color: color.muted, borderBottom: `1px solid ${color.line}`, background: color.subtle }}>
					<span>Mietvertrag</span>
					<span>Mieter</span>
					<span style={{ textAlign: 'right', paddingRight: 28 }}>Saldo</span>
					<span>Offen seit</span>
					<span>Letzte Zahlung</span>
					<span>Erinnert</span>
				</div>
				{accountRows.map((row, index) => {
					const t = progress(frame, 300 + index * 6, 30);
					const arrears = row.saldo < 0;
					return (
						<div
							key={row.tenant}
							style={{
								display: 'grid',
								gridTemplateColumns: columns,
								alignItems: 'center',
								height: 64,
								padding: '0 28px',
								borderTop: index ? `1px solid ${color.line}` : undefined,
								fontSize: 18,
								opacity: t,
								background: arrears ? mix(0, 1, progress(frame, 340, 30)) > 0.5 ? color.dangerSubtle : undefined : undefined
							}}
						>
							<span>{row.unit}</span>
							<span>{row.tenant}</span>
							<span style={{ textAlign: 'right', paddingRight: 28, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: arrears ? color.danger : color.ink }}>
								{euro(row.saldo, { sign: row.saldo > 0 ? 'always' : 'auto' })}
							</span>
							<span>{row.since}</span>
							<span style={{ fontVariantNumeric: 'tabular-nums' }}>{row.last}</span>
							<span style={{ color: arrears ? color.danger : color.muted, fontWeight: arrears ? 500 : 400, display: 'flex', alignItems: 'center', gap: 6 }}>
								{arrears ? <Icon name="alert" size={16} color={color.danger} /> : null}
								{row.note}
							</span>
						</div>
					);
				})}
			</div>

			<div style={{ marginTop: 26, display: 'flex', alignItems: 'flex-end', gap: 36, opacity: strip, transform: `translateY(${(1 - strip) * 20}px)` }}>
				<div style={{ width: 300, flex: 'none' }}>
					<div style={{ fontSize: 18, color: color.muted }}>Soll und Ist · Lena Berger</div>
					<div style={{ fontSize: 40, fontWeight: 600, color: color.danger, letterSpacing: '-0.03em', marginTop: 6 }}>{euro(berger.balance)}</div>
				</div>
				<div style={{ display: 'flex', gap: 10, flex: 1 }}>
					{berger.months.map((month, index) => {
						const paid = index < berger.paidThrough;
						const t = progress(frame, 384 + index * 4, 24);
						return (
							<div key={month} style={{ flex: 1, opacity: t, transform: `translateY(${(1 - t) * 14}px)` }}>
								<div
									style={{
										height: 76,
										borderRadius: 8,
										border: `1.5px ${paid ? 'solid' : 'dashed'} ${paid ? color.ink : color.danger}`,
										background: paid ? color.ink : color.dangerSubtle,
										color: paid ? color.paper : color.danger,
										display: 'flex',
										flexDirection: 'column',
										alignItems: 'center',
										justifyContent: 'center',
										gap: 4,
										fontSize: 15,
										fontVariantNumeric: 'tabular-nums'
									}}
								>
									{paid ? <Icon name="check" size={18} strokeWidth={2.4} /> : <span style={{ fontWeight: 600 }}>offen</span>}
									<span>1.210</span>
								</div>
								<div style={{ textAlign: 'center', fontSize: 15, color: color.muted, marginTop: 8 }}>{month}</div>
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
};
