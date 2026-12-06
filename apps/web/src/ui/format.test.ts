import { describe, expect, it } from 'vitest';
import { formatClock, formatDuration, formatSpeed, lagging } from './format';

describe('format', () => {
	it('shows the sim clock from day 1', () => {
		expect(formatClock(0, 100)).toBe('Day 1 · 00:00:00');
		expect(formatClock(36_000 + 600 + 15.7, 100)).toBe('Day 1 · 01:01:01');
		expect(formatClock(864_000, 100)).toBe('Day 2 · 00:00:00');
	});

	it('shows speeds', () => {
		expect(formatSpeed(0.5)).toBe('0.5×');
		expect(formatSpeed(2.04)).toBe('2×');
		expect(formatSpeed(37.4)).toBe('37×');
	});

	it('shows durations', () => {
		expect(formatDuration(120, 100)).toBe('12s');
		expect(formatDuration(1850, 100)).toBe('3m 05s');
		expect(formatDuration(37_200, 100)).toBe('1h 02m');
	});

	it('flags a sim that falls behind', () => {
		expect(lagging(10, 9.5)).toBe(false);
		expect(lagging(10, 8)).toBe(true);
	});
});
