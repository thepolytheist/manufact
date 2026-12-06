import { presetLayout } from '@manufact/layouts';
import { createSim, restoreSim, type Sim } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { gzipCodec, plainCodec, Recorder } from './recorder';

const layout = presetLayout('small');
const MINUTE = 600;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function sim(): Sim {
	return createSim({ seed: 3, layout });
}

describe('Recorder', () => {
	it('snapshots at the start, then by sim time on a light floor or by work on a heavy one', () => {
		const s = sim();
		const rec = new Recorder({ minSimMs: 60_000, maxSimMs: 600_000, workMs: 2000 });
		rec.observe(s);
		expect(rec.kept.map((k) => k.tick)).toEqual([0]);
		// Light: nothing until 10 sim-minutes.
		for (let m = 1; m <= 10; m++) {
			s.step(MINUTE);
			rec.observe(s);
		}
		expect(rec.kept.map((k) => k.tick)).toEqual([0, 10 * MINUTE]);
		// Heavy: 2 s of stepping work brings it forward, but never before a sim-minute has passed.
		rec.addWork(2500);
		s.step(MINUTE / 2);
		rec.observe(s);
		expect(rec.kept).toHaveLength(2);
		s.step(MINUTE / 2);
		rec.observe(s);
		expect(rec.kept.map((k) => k.tick)).toEqual([0, 10 * MINUTE, 11 * MINUTE]);
		expect(rec.checkpoints.map((c) => c.tick)).toEqual([0, 10 * MINUTE, 11 * MINUTE]);
		expect(rec.head).toBe(11 * MINUTE);
	});

	it('records the commands the sim applied, and the head', () => {
		const s = sim();
		const rec = new Recorder();
		s.setSpeed(3);
		s.step(5);
		rec.observe(s);
		expect(rec.log.map((r) => r.command.type)).toEqual(['setSpeed']);
		expect(rec.head).toBe(5);
	});

	it('keeps snapshots under the budget, always keeping the first and the newest', async () => {
		const s = sim();
		const rec = new Recorder({ minSimMs: 60_000, maxSimMs: 60_000, budgetBytes: 1_500_000, keepNewest: 2 });
		const seen: number[] = [];
		for (let m = 0; m <= 30; m++) {
			rec.observe(s);
			await settle();
			expect(rec.bytes).toBeLessThanOrEqual(1_500_000);
			seen.push(rec.kept.length);
			s.step(MINUTE);
		}
		const ticks = rec.kept.map((k) => k.tick);
		expect(ticks[0]).toBe(0);
		expect(ticks.slice(-2)).toEqual([29 * MINUTE, 30 * MINUTE]);
		expect(ticks.length).toBeLessThan(31);
		// Thinning leaves older times sparser, never denser, than newer ones.
		const gaps = ticks.slice(1).map((t, i) => t - (ticks[i] as number));
		expect(gaps[0]).toBeGreaterThanOrEqual(gaps.at(-1) as number);
		// Every checkpoint is kept even when its snapshot is not.
		expect(rec.checkpoints).toHaveLength(31);
	});

	it('restores a snapshot that carries on like the run it came from', async () => {
		for (const codec of [plainCodec, gzipCodec]) {
			const s = sim();
			const rec = new Recorder({ codec, minSimMs: 60_000, maxSimMs: 60_000 });
			for (let m = 0; m < 3; m++) {
				rec.observe(s);
				s.step(MINUTE);
			}
			rec.observe(s);
			const snap = rec.nearest(2 * MINUTE + 10);
			expect(snap?.tick).toBe(2 * MINUTE);
			const state = await rec.load(snap?.tick as number);
			const back = restoreSim({ ...state, layout: null }, { layout, nextEventSeq: snap?.nextEventSeq as number });
			back.step(MINUTE);
			expect(back.hash()).toBe(s.hash());
			expect(rec.nearest(-1)).toBeNull();
		}
	});

	it('forgets what comes after a branch point', () => {
		const s = sim();
		const rec = new Recorder({ minSimMs: 60_000, maxSimMs: 60_000 });
		for (let m = 0; m <= 5; m++) {
			if (m === 1) s.setSpeed(2);
			if (m === 4) s.setSpeed(5);
			s.flush();
			rec.observe(s);
			s.step(MINUTE);
		}
		expect(rec.log).toHaveLength(2);
		const dropped = rec.truncate(2 * MINUTE + 30, 1);
		expect(dropped.map((r) => r.tick)).toEqual([4 * MINUTE]);
		expect(rec.log).toHaveLength(1);
		expect(rec.head).toBe(2 * MINUTE + 30);
		expect(rec.kept.map((k) => k.tick)).toEqual([0, MINUTE, 2 * MINUTE]);
		expect(rec.checkpoints.map((c) => c.tick)).toEqual([0, MINUTE, 2 * MINUTE]);
	});

	it('keeps a checkpoint the hash after every command of its tick, even ones that arrive later', () => {
		const s = sim();
		const rec = new Recorder();
		rec.observe(s);
		const before = rec.checkpoints[0]?.hash;
		// Sent while the run sits at tick 0, after the snapshot was taken.
		s.enqueue({ type: 'updateSettings', settings: { ordersPerHour: 500 } });
		s.flush();
		rec.observe(s);
		expect(rec.checkpoints[0]).toEqual({ tick: 0, hash: s.hash() });
		expect(rec.checkpoints[0]?.hash).not.toBe(before);
	});

	it('starts a replayed timeline with its checkpoints', () => {
		const rec = new Recorder();
		rec.reset([], 1200, [{ tick: 600, hash: 'ab' }]);
		expect(rec.checkpoints).toEqual([{ tick: 600, hash: 'ab' }]);
		expect(rec.head).toBe(1200);
	});
});
