// sim-core must be deterministic: the same seed and command log always give the same state.
// Biome enforces that (see the sim-core override in biome.json and biome/no-math-random.grit).
// These tests pin down what those rules catch, including cases a text scanner used to miss (#8).
import { describe, expect, it } from 'vitest';
import { biomeLint, determinismViolations, ROOT } from './determinism-guard';

const FLAGGED: readonly (readonly [string, string])[] = [
	['Math.random', 'export const r = Math.random();'],
	['a Math.random reference', 'export const rand = Math.random;'],
	['Date', 'export const t = Date.now();'],
	['new Date', 'export const t = new Date();'],
	['performance.now', 'export const t = performance.now();'],
	['crypto', 'export const id = crypto.randomUUID();'],
	['setTimeout', 'setTimeout(() => {}, 10);'],
	['setInterval', 'setInterval(() => {}, 10);'],
	['queueMicrotask', 'queueMicrotask(() => {});'],
	['process', 'export const env = process.env;'],
	['a from import of a Node built-in', "import { readFileSync } from 'node:fs';\nexport { readFileSync };"],
	['a bare Node built-in', "import { join } from 'path';\nexport { join };"],
	['a Node built-in subpath', "import { readFile } from 'fs/promises';\nexport { readFile };"],
	['a side-effect import of a Node built-in', "import 'node:fs';"],
	['a dynamic import of a Node built-in', "export const { randomUUID } = await import('node:crypto');"],
	['a require of a Node built-in', "export const fs = require('node:fs');"],
	['code after a block comment', '/* Sample draw. */ export const r = Math.random();'],
	['code after a string containing //', "export const marker = '//'; export const r = Math.random();"],
	['code after a regex literal containing //', 'export const marker = /[//]/; export const r = Math.random();'],
	['code between line comments holding block markers', '// /* documentation\nexport const r = Math.random();\n// */'],
	// biome-ignore lint/suspicious/noTemplateCurlyInString: source-code fixture
	['code inside a template literal substitution', 'export const s = `a ${Math.random()} b`;'],
	// The four cases the old hand-written lexer missed (#8).
	['code after an identifier named of', 'const of = 4;\nexport const half = of / 2; export const r = Math.random(); // /'],
	['code after a CRLF line continuation in a string', "export const s = 'a\\\r\nb'; export const r = Math.random();"],
	['a multiline dynamic import', "export const fs = await import(\n  'node:fs'\n);"],
	[
		'code after a regex statement following an if condition',
		'export function f(ok: boolean, s: string) {\n\tif (ok) /[//]/.test(s);\n\treturn Math.random();\n}'
	]
];

const ALLOWED: readonly (readonly [string, string])[] = [
	['relative imports', "import { x } from './index';\nexport { x };"],
	['side-effect relative imports', "import './setup';"],
	['line comments', '// Never call Math.random or import node:fs here.\nexport {};'],
	['block comments', '/* Math.random */ export const x = 1;'],
	['strings that mention banned APIs', "export const s = 'Math.random and node:fs';"],
	['identifiers that merely contain a banned word', 'export const lastDate = 1;'],
	['a local named like a banned global', 'export function f(performanceScore: number) {\n\treturn performanceScore;\n}'],
	['other Math functions', 'export const m = Math.max(1, 2);']
];

describe('sim-core determinism rules', () => {
	// One Biome run for every fixture keeps this fast.
	const results = determinismViolations([...FLAGGED, ...ALLOWED].map(([, code]) => code));
	const flagged = results.slice(0, FLAGGED.length);
	const allowed = results.slice(FLAGGED.length);

	it.each(FLAGGED.map(([what], i) => [what, flagged[i]] as const))('flags %s', (_what, found) => {
		expect(found).not.toEqual([]);
	});

	it.each(ALLOWED.map(([what], i) => [what, allowed[i]] as const))('allows %s', (_what, found) => {
		expect(found).toEqual([]);
	});

	it('finds nothing in sim-core today', () => {
		const diagnostics = biomeLint(ROOT, ['packages/sim-core/src']);
		expect(diagnostics.map((d) => d.category)).toEqual([]);
	});
});
