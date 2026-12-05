// sim-core must be deterministic: the same seed and command log always give the same state.
// Biome bans Date/performance/crypto there; this catches the APIs a lint rule can't name.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SIM_CORE_SRC = join(ROOT, 'packages/sim-core/src');
const BANNED: [RegExp, string][] = [
	[/\bMath\.random\b/, 'Math.random (use the seeded PRNG)'],
	[/\bDate\b/, 'Date (use the sim clock)'],
	[/\bperformance\.now\b/, 'performance.now (use the sim clock)'],
	[/\bsetTimeout\b|\bsetInterval\b/, 'timers (the sim is stepped, not scheduled)'],
	[/from ['"]node:/, 'Node built-ins (sim-core runs in a browser worker)']
];

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = join(dir, e.name);
		if (e.isDirectory()) return sourceFiles(p);
		return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
	});
}

describe('sim-core determinism guard', () => {
	it('uses no wall-clock, randomness or platform APIs', () => {
		const violations: string[] = [];
		for (const file of sourceFiles(SIM_CORE_SRC)) {
			const lines = readFileSync(file, 'utf8').split('\n');
			lines.forEach((line, i) => {
				if (/^\s*(\/\/|\*)/.test(line)) return;
				for (const [re, what] of BANNED) if (re.test(line)) violations.push(`${relative(ROOT, file)}:${i + 1} uses ${what}`);
			});
		}
		expect(violations).toEqual([]);
	});
});
