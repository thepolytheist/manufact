import { generateToteG2P, presetLayout } from '@manufact/layouts';
import { encodeRobots, type RobotFrame } from '@manufact/protocol';
import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';
import {
	blendFactor,
	blendHeading,
	blendRobot,
	cellAt,
	findRobot,
	HEAT_FULL,
	heatColor,
	podY,
	robotColor,
	STATE_COLORS,
	technicianAt,
	topDownHeight,
	worldX,
	worldZ,
	writePathVertices,
	writeTransform,
	yawOf,
	ZONE_COLORS
} from './layout3d';

const grid = presetLayout('small');

describe('cell coordinates', () => {
	it('centres the floor on the origin', () => {
		expect(worldX(grid, 0)).toBeCloseTo(-(grid.width / 2 - 0.5) * grid.cellSize);
		expect(worldX(grid, grid.width - 1)).toBeCloseTo((grid.width / 2 - 0.5) * grid.cellSize);
		expect(worldZ(grid, (grid.depth - 1) / 2)).toBeCloseTo(0);
	});

	it('maps world points back to cells', () => {
		for (const c of [
			{ x: 0, z: 0 },
			{ x: 7, z: 3 },
			{ x: grid.width - 1, z: grid.depth - 1 }
		]) {
			expect(cellAt(grid, worldX(grid, c.x), worldZ(grid, c.z))).toEqual(c);
		}
		expect(cellAt(grid, worldX(grid, -1), 0)).toBeNull();
		expect(cellAt(grid, 0, worldZ(grid, grid.depth))).toBeNull();
	});

	it('turns east-facing models toward +x', () => {
		// A model facing north (−z) rotated by the east yaw faces +x.
		const m = new Matrix4().makeRotationY(yawOf(1));
		const v = { x: 0, y: 0, z: -1 };
		const x = m.elements[0] * v.x + m.elements[4] * v.y + m.elements[8] * v.z;
		const z = m.elements[2] * v.x + m.elements[6] * v.y + m.elements[10] * v.z;
		expect(x).toBeCloseTo(1);
		expect(z).toBeCloseTo(0);
	});
});

describe('colours', () => {
	it('has a colour for every zone the generator uses', () => {
		const zones = new Set(generateToteG2P({ width: 24, depth: 16, cellSize: 1, podDensity: 0.8, stations: 2, chargers: 4 }).zones);
		for (const z of zones) expect(ZONE_COLORS[z]).toMatch(/^#[0-9a-f]{6}$/);
	});

	it('shades a robot by battery, keeping its state hue', () => {
		const full = robotColor(1, 1, [0, 0, 0]);
		const low = robotColor(1, 0, [0, 0, 0]);
		const hex = Number.parseInt(STATE_COLORS.moving.slice(1), 16);
		expect(full[2]).toBeCloseTo((hex & 255) / 255);
		expect(low[2]).toBeCloseTo(full[2] * 0.45);
		expect(robotColor(99, 1, [0, 0, 0])).toEqual(robotColor(0, 1, [0, 0, 0]));
	});
});

describe('blending frames', () => {
	it('moves from the previous frame to the current over one interval', () => {
		expect(blendFactor(100, 133, 133)).toBe(0);
		expect(blendFactor(100, 133, 149.5)).toBeCloseTo(0.5);
		expect(blendFactor(100, 133, 500)).toBe(1);
		expect(blendFactor(133, 133, 140)).toBe(1);
	});

	it('blends headings the short way round', () => {
		expect(blendHeading(3.5, 0.5, 0.5)).toBeCloseTo(4);
		expect(blendHeading(0, 3, 0.5)).toBeCloseTo(-0.5);
		expect(blendHeading(1, 2, 0.25)).toBeCloseTo(1.25);
	});

	const robot = (over: Partial<RobotFrame>): RobotFrame => ({
		id: 1,
		x: 0,
		z: 0,
		heading: 0,
		lift: 0,
		state: 'moving',
		battery: 1,
		pod: null,
		...over
	});

	it('blends a robot between frames, matched by position', () => {
		const prev = encodeRobots([robot({ x: 2, z: 4, lift: 0 })]);
		const curr = encodeRobots([robot({ x: 3, z: 4, lift: 1 })]);
		expect(blendRobot(prev, curr, 0, 0.5)).toEqual({ x: 2.5, z: 4, heading: 0, lift: 0.5 });
	});

	it('jumps when the robots change, as after a load', () => {
		const prev = encodeRobots([robot({ id: 9, x: 2 })]);
		const curr = encodeRobots([robot({ x: 3 })]);
		expect(blendRobot(prev, curr, 0, 0.5).x).toBe(3);
		expect(blendRobot(null, curr, 0, 0.5).x).toBe(3);
	});
});

describe('writeTransform', () => {
	it('matches three.js for a translation, rotation and scale', () => {
		const out = new Float32Array(32);
		writeTransform(out, 1, 1.5, 0.2, -3, 0.7, 2);
		const expected = new Matrix4()
			.makeRotationY(0.7)
			.scale({ x: 2, y: 2, z: 2 } as never)
			.setPosition(1.5, 0.2, -3);
		expect([...out.slice(16)].map((v) => Number(v.toFixed(5)))).toEqual(expected.elements.map((v) => Number(v.toFixed(5))));
	});

	it('raises a lifted pod', () => {
		expect(podY(1) - podY(0)).toBeCloseTo(0.12);
	});
});

describe('cameras', () => {
	it('finds a robot in a frame by id', () => {
		const buf = encodeRobots(
			[3, 5, 8].map((id) => ({ id, x: 0, z: 0, heading: 0, lift: 0, state: 'idle' as const, battery: 1, pod: null }))
		);
		expect(findRobot(buf, 5)).toBe(1);
		expect(findRobot(buf, 4)).toBe(-1);
	});

	it('rises high enough to see the whole floor from above', () => {
		const h = topDownHeight(grid, 16 / 9, 50);
		const halfTan = Math.tan((50 * Math.PI) / 360);
		expect(h * halfTan * 2).toBeGreaterThanOrEqual(grid.depth * grid.cellSize);
		expect(h * halfTan * 2 * (16 / 9)).toBeGreaterThanOrEqual(grid.width * grid.cellSize);
		expect(topDownHeight(grid, 0.5, 50)).toBeGreaterThan(h);
	});
});

describe('overlays', () => {
	it('leaves a cold tile its zone colour and turns a busy one hot', () => {
		const base = [0.2, 0.3, 0.4];
		const tiles = [...base, ...base];
		const out = new Float32Array(6);
		heatColor(tiles, 0, out, 0);
		heatColor(tiles, HEAT_FULL * 3, out, 3);
		expect([...out.slice(0, 3)].map((v) => Number(v.toFixed(3)))).toEqual(base);
		expect(out[3]).toBeCloseTo(1);
		const half = new Float32Array(3);
		heatColor(base, HEAT_FULL / 2, half);
		expect(half[0]).toBeCloseTo(0.6);
	});

	it('writes path segments as world-space line vertices, up to capacity', () => {
		const paths = new Float32Array([0, 0, 1, 0, 1, 0, 1, 2]);
		const out = new Float32Array(12);
		expect(writePathVertices(grid, paths, out, 0.05)).toBe(2);
		expect(out[0]).toBeCloseTo(worldX(grid, 0));
		expect(out[1]).toBe(Math.fround(0.05));
		expect(out[11]).toBeCloseTo(worldZ(grid, 2));
		expect(writePathVertices(grid, paths, new Float32Array(6), 0.05)).toBe(1);
	});
});

describe('technicianAt', () => {
	const walk = { from: { x: 0, z: 0 }, to: { x: 10, z: 4 }, departTick: 100, arriveTick: 200 };
	it('walks from start to end between leaving and arriving', () => {
		expect(technicianAt(walk, 50)).toEqual({ x: 0, z: 0 });
		expect(technicianAt(walk, 150)).toEqual({ x: 5, z: 2 });
		expect(technicianAt(walk, 400)).toEqual({ x: 10, z: 4 });
	});
	it('stands at the end of a walk of no length', () => {
		expect(technicianAt({ ...walk, arriveTick: 100 }, 100)).toEqual({ x: 10, z: 4 });
	});
});
