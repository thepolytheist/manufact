import { parseLayout, presetLayout } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { canEnter, EMPTY, step } from './graph';

const layout = parseLayout(`
X.C.X.X.X.X.
HvH<H<H<H<H<
HvP.P.X.X.H^
H>H>H+H>H>H^
X.X.QvQ^X.X.
X.X.T>Q^X.X.
`);

describe('navigation graph', () => {
	it('follows one-way lanes', () => {
		expect(step(layout, { x: 3, z: 1 }, 3, EMPTY)).toEqual({ x: 2, z: 1 });
		expect(step(layout, { x: 3, z: 1 }, 1, EMPTY)).toBeNull();
	});

	it('lets an empty robot drive under pods but not a loaded one', () => {
		expect(step(layout, { x: 0, z: 2 }, 1, EMPTY)).toEqual({ x: 1, z: 2 });
		expect(step(layout, { x: 1, z: 2 }, 1, EMPTY)).toEqual({ x: 2, z: 2 });
		const carrying = { carrying: true as const, dropAt: { x: 2, z: 2 } };
		expect(step(layout, { x: 0, z: 2 }, 1, carrying)).toBeNull();
		expect(step(layout, { x: 2, z: 1 }, 2, carrying)).toEqual({ x: 2, z: 2 });
	});

	it('never enters blocked or pack/ship cells', () => {
		expect(canEnter(layout, { x: 0, z: 0 }, EMPTY)).toBe(false);
		expect(canEnter(layout, { x: -1, z: 1 }, EMPTY)).toBe(false);
		const big = presetLayout('small');
		expect(canEnter(big, { x: big.width - 1, z: big.depth - 1 }, EMPTY)).toBe(false);
	});

	it('drives the station U-turn in order', () => {
		const carrying = { carrying: true as const, dropAt: null };
		expect(step(layout, { x: 2, z: 3 }, 2, carrying)).toEqual({ x: 2, z: 4 });
		expect(step(layout, { x: 2, z: 5 }, 1, carrying)).toEqual({ x: 3, z: 5 });
		expect(step(layout, { x: 3, z: 4 }, 0, carrying)).toEqual({ x: 3, z: 3 });
		expect(step(layout, { x: 2, z: 5 }, 0, carrying)).toBeNull();
	});
});
