// sim-core must be deterministic: the same seed and command log always give the same state.
// Biome bans Date/performance/crypto there; this catches the APIs a lint rule can't name.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findViolations } from './determinism-guard';

const ROOT = join(import.meta.dirname, '..');
const SIM_CORE_SRC = join(ROOT, 'packages/sim-core/src');

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = join(dir, e.name);
		if (e.isDirectory()) return sourceFiles(p);
		return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
	});
}

describe('sim-core determinism guard', () => {
	it('uses no wall-clock, randomness or platform APIs', () => {
		const violations = sourceFiles(SIM_CORE_SRC).flatMap((file) =>
			findViolations(readFileSync(file, 'utf8')).map((v) => `${relative(ROOT, file)}: ${v}`)
		);
		expect(violations).toEqual([]);
	});
});

describe('findViolations', () => {
	it('reports the right line numbers after multi-line comments', () => {
		expect(findViolations('/*\n\n*/\nconst r = Math.random();')).toEqual(['line 4 uses Math.random (use the seeded PRNG)']);
	});

	it.each([
		['Math.random', 'const r = Math.random();'],
		['Date', 'const t = Date.now();'],
		['timers', 'setTimeout(tick, 10);'],
		['a from import of a Node built-in', "import { readFileSync } from 'node:fs';"],
		['a side-effect import of a Node built-in', "import 'node:fs';"],
		['a dynamic import of a Node built-in', "const { randomUUID } = await import('node:crypto');"],
		['a require of a Node built-in', "const fs = require('node:fs');"],
		['code after a block comment', '/* Sample draw. */ const r = Math.random();'],
		['code after a multi-line block comment', '/**\n * Docs.\n */ const r = Math.random();'],
		['code after a string containing //', "const marker = '//'; const r = Math.random();"],
		['code after a string containing /*', 'const marker = "/*"; const r = Math.random(); // */'],
		['code after a regex literal containing //', 'const marker = /[//]/; const r = Math.random();'],
		['code after a regex literal containing /*', 'const re = /a\\/*/g; const r = Math.random();'],
		['code after a returned regex literal', 'return /\\/\\//.test(s) && Math.random();'],
		['code after a division and a line comment on the next line', 'const half = total / 2; // ratio\nconst r = Math.random();'],
		['code between line comments holding block markers', '// /* documentation\nconst r = Math.random();\n// */'],
		// biome-ignore lint/suspicious/noTemplateCurlyInString: source-code fixture
		['code inside a template literal substitution', 'const s = `a ${Math.random()} b`;'],
		// biome-ignore lint/suspicious/noTemplateCurlyInString: source-code fixture
		['code after a template literal containing //', 'const u = `http://x/${id}`; const r = Math.random();']
	])('flags %s', (_what, line) => {
		expect(findViolations(line)).toHaveLength(1);
	});

	it.each([
		['relative imports', "import { createSim } from './index';"],
		['side-effect relative imports', "import './setup';"],
		['line comments', '// Never call Math.random or import node:fs here.'],
		['trailing line comments', 'const x = 1; // not Math.random'],
		['block comments', '/* Math.random */ const x = 1;'],
		['multi-line block comments', '/**\n * Math.random and Date are banned.\n */'],
		['identifiers that merely contain a banned word', 'const lastDate = tick;'],
		['a division followed by a line comment', 'const half = total / 2; // Math.random would be wrong here'],
		['a regex literal followed by a line comment', 'const re = /ab+c/i; // Math.random']
	])('allows %s', (_what, line) => {
		expect(findViolations(line)).toEqual([]);
	});
});
