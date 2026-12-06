import { gridSize } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { sceneConfig } from './framing';

const distance = ([x, y, z]: [number, number, number]) => Math.hypot(x, y, z);

/** True if every floor corner projects inside the viewport for a camera looking at the origin. */
function floorFits(aspect: number): boolean {
	const { camera, fov, floor } = sceneConfig(gridSize('small'), aspect);
	const dist = distance(camera);
	const forward = camera.map((c) => -c / dist) as [number, number, number];
	// Camera basis: right = forward × up(0,1,0), up = right × forward.
	const right = normalize([-forward[2], 0, forward[0]]);
	const up = cross(right, forward);
	const tanV = Math.tan((fov * Math.PI) / 360);
	const tanH = tanV * aspect;
	return [-1, 1].every((sx) =>
		[-1, 1].every((sz) => {
			const rel: [number, number, number] = [(sx * floor.x) / 2 - camera[0], -camera[1], (sz * floor.z) / 2 - camera[2]];
			const depth = dot(rel, forward);
			return Math.abs(dot(rel, right) / depth) <= tanH && Math.abs(dot(rel, up) / depth) <= tanV;
		})
	);
}

describe('sceneConfig', () => {
	it('places the camera above the floor', () => {
		expect(sceneConfig(gridSize('small')).camera[1]).toBeGreaterThan(0);
	});

	it('pulls the camera back for bigger floors', () => {
		expect(distance(sceneConfig(gridSize('large')).camera)).toBeGreaterThan(distance(sceneConfig(gridSize('small')).camera));
	});

	it('pulls the camera back on portrait screens', () => {
		expect(distance(sceneConfig(gridSize('small'), 390 / 844).camera)).toBeGreaterThan(
			distance(sceneConfig(gridSize('small'), 16 / 9).camera)
		);
	});

	it.each([16 / 9, 4 / 3, 1, 390 / 844, 9 / 21])('shows every floor corner at aspect %f', (aspect) => {
		expect(floorFits(aspect)).toBe(true);
	});

	it('rejects a bad aspect ratio', () => {
		expect(() => sceneConfig(gridSize('small'), 0)).toThrow(RangeError);
		expect(() => sceneConfig(gridSize('small'), Number.NaN)).toThrow(RangeError);
	});
});

function dot(a: number[], b: number[]): number {
	return a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
}

function cross([ax, ay, az]: number[], [bx, by, bz]: number[]): [number, number, number] {
	return [
		(ay ?? 0) * (bz ?? 0) - (az ?? 0) * (by ?? 0),
		(az ?? 0) * (bx ?? 0) - (ax ?? 0) * (bz ?? 0),
		(ax ?? 0) * (by ?? 0) - (ay ?? 0) * (bx ?? 0)
	];
}

function normalize(v: [number, number, number]): [number, number, number] {
	const len = Math.hypot(...v);
	return [v[0] / len, v[1] / len, v[2] / len];
}
