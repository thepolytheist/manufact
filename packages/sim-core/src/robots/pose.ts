/**
 * Continuous robot poses, for drawing. The sim moves robots cell to cell on whole ticks; this
 * reads a robot's plan and timers to say where it is between them, at a fractional tick. It is
 * pure: it reads the state and changes nothing, so it can't affect determinism.
 */
import type { Cell } from '@manufact/layouts';
import type { Heading, Robot } from '../model';
import { ticksFor } from './kinematics';

export interface Pose {
	/** Position in cell units: integers are cell centres. */
	x: number;
	z: number;
	/** Heading in quarter turns, 0 north to just under 4; fractional mid-turn. */
	heading: number;
	/** How far a pod is raised: 0 down, 1 up. */
	lift: number;
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const clamp01 = (f: number) => Math.min(1, Math.max(0, f));

/** Heading part-way through a turn from `from` to `to`, the short way round. */
function turning(from: Heading, to: Heading, f: number): number {
	const diff = ((to - from + 6) % 4) - 2;
	return (from + diff * f + 4) % 4;
}

/** Where `robot` is at `tick`, which may be fractional and may be ahead of the state's tick along its plan. */
export function robotPose(robot: Robot, tick: number, tickMs: number): Pose {
	let x = robot.cell.x;
	let z = robot.cell.z;
	let heading: number = robot.heading;
	const plan = robot.plan;
	if (plan) {
		let cell: Cell = plan.from;
		let h: Heading = plan.heading;
		x = cell.x;
		z = cell.z;
		heading = h;
		for (const seg of plan.segments) {
			if (seg.kind === 'turn') {
				if (tick < seg.start) break;
				if (tick < seg.end) {
					heading = turning(h, seg.heading, (tick - seg.start) / (seg.end - seg.start));
					break;
				}
				h = seg.heading;
				heading = h;
				continue;
			}
			const { cells, times } = seg;
			if (tick < (times[0] as number)) break;
			h = seg.heading;
			heading = h;
			const last = cells.length;
			if (tick >= (times[last] as number)) {
				cell = cells[last - 1] as Cell;
				x = cell.x;
				z = cell.z;
				continue;
			}
			// Between the centres of cell i (i = 0 is where the run starts) and cell i + 1.
			let i = 0;
			while ((times[i + 1] as number) <= tick) i++;
			const a = i === 0 ? cell : (cells[i - 1] as Cell);
			const b = cells[i] as Cell;
			const t0 = times[i] as number;
			const f = clamp01((tick - t0) / ((times[i + 1] as number) - t0));
			x = lerp(a.x, b.x, f);
			z = lerp(a.z, b.z, f);
			break;
		}
	}
	let lift = robot.podId === null ? 0 : 1;
	if (robot.busyUntil !== null && (robot.state === 'lifting' || robot.state === 'lowering')) {
		const span = ticksFor(robot.state === 'lifting' ? robot.kin.liftMs : robot.kin.lowerMs, tickMs);
		const left = span > 0 ? clamp01((robot.busyUntil - tick) / span) : 0;
		lift = robot.state === 'lifting' ? 1 - left : left;
	}
	return { x, z, heading, lift };
}
