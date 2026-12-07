import { type PointerEvent, useState } from 'react';
import { bandPath, downsampleIndexes, linear, linePath, nearest, niceTicks, type Point, yDomain } from './charts';
import { formatClock } from './format';

export interface ChartSeries {
	key: string;
	label: string;
	/** A CSS colour, normally a `--series-n` variable. */
	color: string;
	points: readonly Point[];
}

interface Props {
	title: string;
	/** Unit of the y values, shown on the axis and in the tooltip. */
	unit: string;
	/** The lines, all with the same x values (they are thinned together, by the same indexes). */
	series: readonly ChartSeries[];
	/** A light wash from the first series up to these values (e.g. the maximum over the mean), at the same x values. */
	band?: { label: string; upper: readonly Point[] };
	/** The x range shown, in sim minutes. */
	xDomain: readonly [number, number];
	/** Fixed y range; by default 0 to a round number above the data. */
	yMax?: number;
	/** The values are counts: y ticks only at whole numbers. */
	integer?: boolean;
	format: (v: number) => string;
	tickMs: number;
	width: number;
	height: number;
}

const M = { top: 6, right: 8, bottom: 18, left: 34 };

/**
 * A small line chart in SVG: one y axis, hairline grid, 2px lines, a legend for two or more
 * series, and a crosshair with the values at the nearest sample on hover.
 */
export function LineChart(props: Props) {
	const { title, unit, series, band, xDomain, format, tickMs, width, height } = props;
	const [hover, setHover] = useState<number | null>(null);
	// One set of indexes for every line and the band, so they stay paired at the same x, holding
	// each one's own peaks.
	const keep = downsampleIndexes([...series.map((s) => s.points), ...(band ? [band.upper] : [])]);
	const thin = (points: readonly Point[]) => keep.flatMap((i) => (points[i] ? [points[i] as Point] : []));
	const lines = series.map((s) => ({ ...s, all: s.points, points: thin(s.points) }));
	const upper = band ? thin(band.upper) : null;
	const values = [...series.flatMap((s) => s.points.map((p) => p[1])), ...(band?.upper.map((p) => p[1]) ?? [])];
	const [y0, y1] = props.yMax === undefined ? yDomain(values) : [0, props.yMax];
	const x = linear(xDomain[0], xDomain[1], M.left, width - M.right);
	const y = linear(y0, y1, height - M.bottom, M.top);
	const xTicks = niceTicks(xDomain[0], xDomain[1], 4).filter((t) => t >= xDomain[0]);
	const yTicks = niceTicks(y0, y1, 3).filter((t) => !props.integer || Number.isInteger(t));
	const empty = series.every((s) => s.points.every((p) => p[1] === null));
	// Hover snaps to the nearest minute of the full data, so points the thinning left out can be read too.
	const base = series[0]?.points ?? [];
	const at = hover === null ? -1 : nearest(base, hover);
	const hx = at < 0 ? null : (base[at] as Point)[0];

	const onMove = (e: PointerEvent<SVGRectElement>) => {
		const rect = e.currentTarget.getBoundingClientRect();
		const px = M.left + ((e.clientX - rect.left) / rect.width) * (width - M.left - M.right);
		setHover(xDomain[0] + ((px - M.left) / (width - M.left - M.right)) * (xDomain[1] - xDomain[0]));
	};
	// Read from the full data, not the thinned lines.
	const valueAt = (points: readonly Point[]) => {
		if (hx === null) return null;
		const p = points[nearest(points, hx)];
		return p && Math.abs(p[0] - hx) < 1e-9 ? p[1] : null;
	};

	return (
		<figure className="chart">
			<figcaption>
				<span className="chart-title">{title}</span>
				{series.length > 1 && (
					<span className="legend">
						{series.map((s) => (
							<span key={s.key}>
								<i style={{ background: s.color }} />
								{s.label}
							</span>
						))}
						{band && (
							<span>
								<i className="band" style={{ background: series[0]?.color }} />
								{band.label}
							</span>
						)}
					</span>
				)}
			</figcaption>
			<div className="chart-plot">
				<svg width={width} height={height} role="img" aria-label={`${title}, ${unit}`}>
					{yTicks.map((t) => (
						<g key={t}>
							<line className="grid" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
							<text className="tick" x={M.left - 4} y={y(t)} dy="0.32em" textAnchor="end">
								{format(t)}
							</text>
						</g>
					))}
					{xTicks.map((t) => (
						<text key={t} className="tick" x={x(t)} y={height - 4} textAnchor="middle">
							{formatClock(t * (60_000 / tickMs), tickMs)
								.replace(/^Day \d+ · /, '')
								.slice(0, 5)}
						</text>
					))}
					{band && upper && lines[0] && <path d={bandPath(lines[0].points, upper, x, y)} fill={lines[0].color} opacity={0.12} />}
					{lines.map((s) => (
						<path
							key={s.key}
							d={linePath(s.points, x, y)}
							fill="none"
							stroke={s.color}
							strokeWidth={2}
							strokeLinejoin="round"
							strokeLinecap="round"
						/>
					))}
					{hx !== null && (
						<g>
							<line className="crosshair" x1={x(hx)} x2={x(hx)} y1={M.top} y2={height - M.bottom} />
							{lines.map((s) => {
								const v = valueAt(s.all);
								return v === null ? null : <circle key={s.key} cx={x(hx)} cy={y(v)} r={4} fill={s.color} className="dot" />;
							})}
						</g>
					)}
					{empty && (
						<text className="tick" x={(M.left + width) / 2} y={height / 2} textAnchor="middle">
							Waiting for data…
						</text>
					)}
					<rect
						className="hit"
						x={M.left}
						y={M.top}
						width={width - M.left - M.right}
						height={height - M.top - M.bottom}
						onPointerMove={onMove}
						onPointerLeave={() => setHover(null)}
					/>
				</svg>
				{hx !== null && (
					<div className="chart-tip" style={{ left: Math.min(x(hx) + 8, width - 140) }} role="status">
						<div className="muted">{formatClock(hx * (60_000 / tickMs), tickMs)}</div>
						{lines.map((s) => {
							const v = valueAt(s.all);
							return (
								<div key={s.key}>
									<i style={{ background: s.color }} />
									{s.label}: {v === null ? '–' : `${format(v)} ${unit}`}
								</div>
							);
						})}
						{band && upper && (
							<div>
								{band.label}: {(() => {
									const v = valueAt(band.upper);
									return v === null ? '–' : `${format(v)} ${unit}`;
								})()}
							</div>
						)}
					</div>
				)}
			</div>
		</figure>
	);
}
