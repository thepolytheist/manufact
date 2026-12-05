import { describe, expect, it } from 'vitest';
import { isCommand } from './index';

describe('isCommand', () => {
	it('accepts well-formed commands', () => {
		expect(isCommand({ type: 'pause' })).toBe(true);
		expect(isCommand({ type: 'step', ticks: 5 })).toBe(true);
		expect(isCommand({ type: 'setSpeed', multiplier: 2 })).toBe(true);
	});

	it('rejects malformed messages', () => {
		expect(isCommand(null)).toBe(false);
		expect(isCommand('pause')).toBe(false);
		expect(isCommand({ type: 'explode' })).toBe(false);
		expect(isCommand({ type: 'step', ticks: -1 })).toBe(false);
		expect(isCommand({ type: 'setSpeed', multiplier: 0 })).toBe(false);
		expect(isCommand({ type: 'setSpeed', multiplier: Number.NaN })).toBe(false);
	});
});
