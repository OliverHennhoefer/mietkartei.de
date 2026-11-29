import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Card, Pill } from '../components/AppUI';
import { Count, Headline, Marker } from '../components/Type';
import { forecast, returns, tax } from '../data';
import { euro, percent } from '../lib/format';
import { ease, progress } from '../lib/motion';
import { color } from '../theme';

// 00:30 Finanzielle Übersicht. From the rent that came in to the cash that is left: the bridge of
// the last twelve months, then returns, the forecast and the figures for the Anlage V.

const CHART = { x: 120, baseline: 880, height: 430, bar: 150, gap: 46 };

export const Finance: React.FC = () => {
	const frame = useCurrentFrame();
	const max = returns.waterfall[0].value;
	const px = (value: number) => (value / max) * CHART.height;

	let running = 0;
	const bars = returns.waterfall.map((step, index) => {
		const last = index === returns.waterfall.length - 1;
		const from = last ? 0 : index === 0 ? 0 : running;
		const to = last ? step.value : running + step.value;
		if (!last) running = to;
		return { ...step, from, to, last };
	});

	return (
		<AbsoluteFill style={{ background: color.paper }}>
			<div style={{ position: 'absolute', left: 120, top: 84 }}>
				<Headline
					lines={[
						'Wissen, was am Ende',
						<>
							<Marker at={80}>übrig bleibt.</Marker>
						</>
					]}
					at={40}
					size={72}
				/>
			</div>

			<div style={{ position: 'absolute', left: CHART.x, top: 344, fontSize: 18, color: color.muted, opacity: progress(frame, 56, 30) }}>
				Vom Mieteingang zum Cashflow · letzte 12 Monate
			</div>
			<div style={{ position: 'absolute', left: CHART.x, top: CHART.baseline, width: 5 * CHART.bar + 4 * CHART.gap, height: 1, background: color.ink, opacity: progress(frame, 50, 30) }} />
			{bars.map((bar, index) => {
				const t = progress(frame, 64 + index * 20, 40, ease.out);
				const top = Math.max(bar.from, bar.to);
				const bottom = Math.min(bar.from, bar.to);
				const height = px(top - bottom);
				const x = CHART.x + index * (CHART.bar + CHART.gap);
				const fill = index === 0 ? color.ink : bar.last ? color.highlight : '#cfcfcf';
				// Falling steps grow downwards from the previous total, the others upwards.
				const falling = bar.value < 0;
				const shownHeight = height * t;
				const y = falling ? CHART.baseline - px(top) : CHART.baseline - px(bottom) - shownHeight;
				return (
					<React.Fragment key={bar.label}>
						{index > 0 ? (
							<div
								style={{
									position: 'absolute',
									left: x - CHART.gap,
									top: CHART.baseline - px(bars[index - 1].last ? 0 : bars[index - 1].to) - 0.5,
									width: CHART.gap,
									borderTop: `1px dashed ${color.faint}`,
									opacity: t
								}}
							/>
						) : null}
						<div
							style={{
								position: 'absolute',
								left: x,
								top: y,
								width: CHART.bar,
								height: shownHeight,
								background: fill,
								border: bar.last ? `1.5px solid ${color.ink}` : undefined,
								borderRadius: 4
							}}
						/>
						<div style={{ position: 'absolute', left: x, top: CHART.baseline + 16, width: CHART.bar + 30, opacity: t }}>
							<div style={{ fontSize: 21, fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
								<Count value={bar.value} at={64 + index * 20} duration={40} format={(v) => euro(v, { decimals: 0 })} />
							</div>
							<div style={{ fontSize: 17, color: color.muted, marginTop: 4 }}>{bar.label}</div>
						</div>
					</React.Fragment>
				);
			})}

			<div style={{ position: 'absolute', left: 1240, top: 300, width: 560, display: 'flex', flexDirection: 'column', gap: 18 }}>
				<Rise frame={frame} at={190}>
					<Card style={{ padding: '22px 26px' }}>
						<div style={{ fontSize: 16, color: color.muted, marginBottom: 12 }}>Rendite · letzte 12 Monate</div>
						<div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
							{[
								[returns.gross, 'brutto'],
								[returns.net, 'netto'],
								[returns.equity, 'Eigenkapital']
							].map(([value, label]) => (
								<div key={label as string}>
									<div style={{ fontSize: 34, fontWeight: 600, letterSpacing: '-0.03em' }}>
										<Count value={value as number} at={196} duration={44} format={(v) => percent(v)} />
									</div>
									<div style={{ fontSize: 16, color: color.muted }}>{label}</div>
								</div>
							))}
						</div>
						<div style={{ marginTop: 14 }}>
							<Pill>{euro(returns.cashflowMonthly, { sign: 'always' })} Cashflow im Monat</Pill>
						</div>
					</Card>
				</Rise>
				<Rise frame={frame} at={222}>
					<Card style={{ padding: '22px 26px' }}>
						<div style={{ fontSize: 16, color: color.muted, marginBottom: 8 }}>Prognose · nächste zwölf Monate</div>
						<div style={{ fontSize: 34, fontWeight: 600, letterSpacing: '-0.03em' }}>
							<Count value={forecast.cashflow} at={228} duration={44} format={(v) => euro(v, { sign: 'always' })} />
						</div>
						<div style={{ fontSize: 16, color: color.muted, marginTop: 2 }}>
							Cashflow, dazu {euro(forecast.settlements)} erwartete Nachzahlungen
						</div>
					</Card>
				</Rise>
				<Rise frame={frame} at={254}>
					<Card style={{ padding: '22px 26px' }}>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
							<span style={{ fontSize: 16, color: color.muted }}>
								Steuer · Anlage V {tax.year} · {tax.property}
							</span>
							<span style={{ display: 'flex', gap: 6 }}>
								<Pill tone="outline">PDF</Pill>
								<Pill tone="outline">CSV</Pill>
							</span>
						</div>
						{tax.lines.map((line, index) => (
							<div
								key={line.line}
								style={{
									display: 'grid',
									gridTemplateColumns: '84px 1fr auto',
									padding: '9px 0',
									borderTop: index ? `1px solid ${color.line}` : undefined,
									fontSize: 18,
									fontWeight: index === 2 ? 600 : 400
								}}
							>
								<span style={{ color: color.muted }}>Zeile {line.line}</span>
								<span>{line.label}</span>
								<span style={{ fontVariantNumeric: 'tabular-nums' }}>{euro(line.value, { sign: index === 2 ? 'always' : 'auto' })}</span>
							</div>
						))}
					</Card>
				</Rise>
			</div>
		</AbsoluteFill>
	);
};

const Rise: React.FC<{ frame: number; at: number; children: React.ReactNode }> = ({ frame, at, children }) => {
	const t = progress(frame, at, 40);
	return <div style={{ opacity: t, transform: `translateY(${(1 - t) * 40}px)` }}>{children}</div>;
};
