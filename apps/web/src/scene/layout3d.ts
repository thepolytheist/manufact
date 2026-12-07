/**
 * Pure helpers the 3D view is built on: where a cell is in the world, what colour things are,
 * how to blend two pose frames, and how to write an instance's transform. Kept free of React and
 * rendering so they can be tested directly.
 *
 * World axes: the floor's centre is the origin, x runs east and z south, as in the layout. A
 * cell's centre is at ((x + 0.5)·size − width·size/2, 0, (z + 0.5)·size − depth·size/2).
 */
import type { Layout, Zone } from '@manufact/layouts';
import { F, ROBOT_STATES, ROBOT_STRIDE } from '@manufact/protocol';
import type { RobotState, StationKind } from '@manufact/sim-core';
import { Sphere, Vector3 } from 'three';

export type FloorGrid = Pick<Layout, 'width' | 'depth' | 'cellSize'>;

/** A sphere around the floor and everything standing on it, as `{center, radius}` for three's Sphere. */
export function floorSphere(grid: FloorGrid): Sphere {
	const radius = Math.hypot(grid.width * grid.cellSize, grid.depth * grid.cellSize, 6) / 2;
	return new Sphere(new Vector3(0, 1, 0), radius);
}

/** World x of a (possibly fractional) cell column's centre. */
export const worldX = (grid: FloorGrid, x: number): number => (x + 0.5 - grid.width / 2) * grid.cellSize;
/** World z of a (possibly fractional) cell row's centre. */
export const worldZ = (grid: FloorGrid, z: number): number => (z + 0.5 - grid.depth / 2) * grid.cellSize;

/** The cell under a world point, or null off the floor. */
export function cellAt(grid: FloorGrid, wx: number, wz: number): { x: number; z: number } | null {
	const x = Math.floor(wx / grid.cellSize + grid.width / 2);
	const z = Math.floor(wz / grid.cellSize + grid.depth / 2);
	return x >= 0 && z >= 0 && x < grid.width && z < grid.depth ? { x, z } : null;
}

/**
 * Rotation about y for a heading in quarter turns (0 north, 1 east, …). Models face north (−z)
 * unrotated, and a positive rotation about y turns them west, so east is −π/2.
 */
export const yawOf = (heading: number): number => (-heading * Math.PI) / 2;

export const ZONE_COLORS: Record<Zone, string> = {
	storage: '#2a2f38',
	highway: '#3b4352',
	queue: '#4d4a2c',
	station: '#2f6040',
	charger: '#1f4f69',
	packShip: '#563b5a',
	dock: '#4a3f2e',
	buffer: '#25343a',
	blocked: '#141619'
};

export const STATE_COLORS: Record<RobotState, string> = {
	idle: '#8a94a6',
	moving: '#3d8bfd',
	turning: '#3d8bfd',
	lifting: '#f0ad4e',
	lowering: '#f0ad4e',
	atStation: '#4cc790',
	charging: '#2ec4d6',
	waiting: '#ff8c42',
	faulted: '#e5484d'
};

export const STATION_COLORS: Record<StationKind, string> = {
	pick: '#4cc790',
	pack: '#b07cc6',
	ship: '#d6a24c',
	exception: '#e5484d',
	inbound: '#d6a24c',
	outbound: '#b07cc6',
	depal: '#4cc790',
	pal: '#3d8bfd',
	conveyor: '#8a94a6'
};

/** Robot colour as linear-ish RGB in 0..1: its state colour, darkened as the battery runs down. */
export function robotColor(stateCode: number, battery: number, out: [number, number, number]): [number, number, number] {
	const hex = STATE_COLORS[ROBOT_STATES[stateCode] ?? 'idle'];
	const n = Number.parseInt(hex.slice(1), 16);
	const shade = 0.45 + 0.55 * Math.min(1, Math.max(0, battery));
	out[0] = (((n >> 16) & 255) / 255) * shade;
	out[1] = (((n >> 8) & 255) / 255) * shade;
	out[2] = ((n & 255) / 255) * shade;
	return out;
}

/**
 * How far between the previous and current frames to draw at `now`: 0 at the moment the current
 * frame arrived, 1 one frame interval later. Drawing a frame behind keeps motion smooth at the
 * cost of one frame of latency.
 */
export function blendFactor(prevAt: number, currAt: number, now: number): number {
	const span = currAt - prevAt;
	if (!(span > 0)) return 1;
	return Math.min(1, Math.max(0, (now - currAt) / span));
}

/** Heading between two, the short way round, in quarter turns. */
export function blendHeading(a: number, b: number, f: number): number {
	let d = b - a;
	if (d > 2) d -= 4;
	else if (d < -2) d += 4;
	return a + d * f;
}

/** One robot's pose blended between two frames (matched by position in the buffer). */
export function blendRobot(
	prev: Float32Array | null,
	curr: Float32Array,
	i: number,
	f: number
): { x: number; z: number; heading: number; lift: number } {
	const o = i * ROBOT_STRIDE;
	const at = (buf: Float32Array, k: number) => buf[o + k] as number;
	// After a load the robot set changes: don't blend across it.
	if (!prev || prev.length !== curr.length || at(prev, F.id) !== at(curr, F.id)) {
		return { x: at(curr, F.x), z: at(curr, F.z), heading: at(curr, F.heading), lift: at(curr, F.lift) };
	}
	const lerp = (k: number) => at(prev, k) + (at(curr, k) - at(prev, k)) * f;
	return { x: lerp(F.x), z: lerp(F.z), heading: blendHeading(at(prev, F.heading), at(curr, F.heading), f), lift: lerp(F.lift) };
}

/**
 * Writes a translation plus rotation about y into a column-major 4×4 matrix array (as three.js
 * stores instance matrices) at instance `i`, with an optional uniform scale.
 */
export function writeTransform(out: { [index: number]: number }, i: number, x: number, y: number, z: number, yaw: number, scale = 1): void {
	const o = i * 16;
	const c = Math.cos(yaw) * scale;
	const s = Math.sin(yaw) * scale;
	out[o] = c;
	out[o + 1] = 0;
	out[o + 2] = -s;
	out[o + 3] = 0;
	out[o + 4] = 0;
	out[o + 5] = scale;
	out[o + 6] = 0;
	out[o + 7] = 0;
	out[o + 8] = s;
	out[o + 9] = 0;
	out[o + 10] = c;
	out[o + 11] = 0;
	out[o + 12] = x;
	out[o + 13] = y;
	out[o + 14] = z;
	out[o + 15] = 1;
}

/** Model sizes, in metres. A robot drives under a pod; lifting raises the pod by `podLift`. */
export const DIMENSIONS = {
	robot: { width: 0.8, height: 0.3, length: 0.95 },
	pod: { width: 0.92, height: 1.25, clearance: 0.36 },
	podLift: 0.12
} as const;

/** Height of a pod's centre for a lift amount from 0 to 1. */
export const podY = (lift: number): number => DIMENSIONS.pod.clearance + DIMENSIONS.pod.height / 2 + lift * DIMENSIONS.podLift;

/** Position of robot `id` in a frame buffer, or -1. */
export function findRobot(buf: Float32Array, id: number): number {
	for (let i = 0; i * ROBOT_STRIDE < buf.length; i++) if (buf[i * ROBOT_STRIDE + F.id] === id) return i;
	return -1;
}

/** Camera height that shows the whole floor looking straight down, at a viewport aspect and vertical fov (degrees). */
export function topDownHeight(grid: FloorGrid, aspect: number, fov: number): number {
	const halfTan = Math.tan((fov * Math.PI) / 360);
	const depth = grid.depth * grid.cellSize;
	const width = grid.width * grid.cellSize;
	return (Math.max(depth, width / Math.max(aspect, 1e-6)) / (2 * halfTan)) * 1.08;
}

/** Holds on a cell at which the heat overlay is fully hot. */
export const HEAT_FULL = 4;
const HOT: [number, number, number] = [1, 0.32, 0.12];

/**
 * Tints a tile for the heat overlay: its zone colour (RGB 0..1 at `base[at]`) blended towards hot
 * orange by `holds / HEAT_FULL`, written to `out[at]`. Zero holds leaves the zone colour.
 */
export function heatColor(base: ArrayLike<number>, holds: number, out: { [i: number]: number }, at = 0): void {
	const f = Math.min(1, holds / HEAT_FULL);
	for (let k = 0; k < 3; k++) {
		const b = base[at + k] as number;
		out[at + k] = b + ((HOT[k] as number) - b) * f;
	}
}

/** Turns overlay path segments (x1, z1, x2, z2 in cells) into line vertices in world space, at height `y`. Returns segments written. */
export function writePathVertices(grid: FloorGrid, paths: Float32Array, out: Float32Array, y: number): number {
	const segments = Math.min(Math.floor(paths.length / 4), Math.floor(out.length / 6));
	for (let s = 0; s < segments; s++) {
		const i = s * 4;
		const o = s * 6;
		out[o] = worldX(grid, paths[i] as number);
		out[o + 1] = y;
		out[o + 2] = worldZ(grid, paths[i + 1] as number);
		out[o + 3] = worldX(grid, paths[i + 2] as number);
		out[o + 4] = y;
		out[o + 5] = worldZ(grid, paths[i + 3] as number);
	}
	return segments;
}

/**
 * Where a technician is drawn at `tick`, in cells: on the way from `from` to `to`, at a steady
 * pace between leaving and arriving (they walk an L, but a straight line reads fine from above).
 */
export function technicianAt(
	t: { from: { x: number; z: number }; to: { x: number; z: number }; departTick: number; arriveTick: number },
	tick: number
): { x: number; z: number } {
	const span = t.arriveTick - t.departTick;
	const f = span <= 0 ? 1 : Math.min(1, Math.max(0, (tick - t.departTick) / span));
	return { x: t.from.x + (t.to.x - t.from.x) * f, z: t.from.z + (t.to.z - t.from.z) * f };
}
