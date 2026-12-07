import { describe, expect, it } from 'vitest';
import { nudge } from './scrub';

describe('nudge', () => {
	it('moves the scrubber a sim-minute at a time, within the recording', () => {
		expect(nudge(1000, 'ArrowRight', 5000, 600)).toBe(1600);
		expect(nudge(1000, 'ArrowUp', 5000, 600)).toBe(1600);
		expect(nudge(1000, 'ArrowLeft', 5000, 600)).toBe(400);
		expect(nudge(300, 'ArrowDown', 5000, 600)).toBe(0);
		expect(nudge(4800, 'ArrowRight', 5000, 600)).toBe(5000);
		expect(nudge(4800, 'Home', 5000, 600)).toBe(0);
		expect(nudge(10, 'End', 5000, 600)).toBe(5000);
		expect(nudge(10, 'a', 5000, 600)).toBeNull();
	});
});
