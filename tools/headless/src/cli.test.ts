import { describe, expect, it } from 'vitest';
import { parseArgs, run } from './cli';

describe('headless cli', () => {
	it('has defaults', () => {
		expect(parseArgs([])).toEqual({ preset: 'small', ticks: 600 });
	});

	it('parses flags', () => {
		expect(parseArgs(['--preset', 'large', '--ticks', '10'])).toEqual({ preset: 'large', ticks: 10 });
	});

	it('rejects bad input', () => {
		expect(() => parseArgs(['--preset', 'huge'])).toThrow(/Unknown preset/);
		expect(() => parseArgs(['--ticks', '-3'])).toThrow(/non-negative/);
		expect(() => parseArgs(['--wat'])).toThrow(/Unexpected argument/);
	});

	it('reports the simulated time', () => {
		expect(run({ preset: 'small', ticks: 50 })).toContain('simTime=5s');
	});
});
