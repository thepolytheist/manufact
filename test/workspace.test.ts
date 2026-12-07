// Keeps the workspace wiring honest: every package is type-checked, tested and named consistently.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const GROUPS = ['packages', 'apps', 'tools'];
const workspaces = GROUPS.flatMap((g) =>
	readdirSync(join(ROOT, g), { withFileTypes: true })
		.filter((e) => e.isDirectory() && existsSync(join(ROOT, g, e.name, 'package.json')))
		.map((e) => `${g}/${e.name}`)
);
const rootTsconfig = JSON.parse(readFileSync(join(ROOT, 'tsconfig.json'), 'utf8')) as { references: { path: string }[] };

function hasTest(dir: string): boolean {
	return readdirSync(dir, { withFileTypes: true }).some((e) =>
		e.isDirectory() ? hasTest(join(dir, e.name)) : /\.test\.tsx?$/.test(e.name)
	);
}

describe.each(workspaces)('%s', (ws) => {
	const pkg = JSON.parse(readFileSync(join(ROOT, ws, 'package.json'), 'utf8')) as { name: string; private?: boolean };

	it('is named @manufact/<folder> and private', () => {
		expect(pkg.name).toBe(`@manufact/${ws.split('/')[1]}`);
		expect(pkg.private).toBe(true);
	});

	it('is referenced from the root tsconfig', () => {
		expect(rootTsconfig.references.map((r) => r.path)).toContain(ws);
	});

	it('has at least one test', () => {
		expect(hasTest(join(ROOT, ws, 'src'))).toBe(true);
	});
});

describe('module names', () => {
	// Windows and macOS file systems ignore case by default: there `./ui/Timeline` could load
	// `timeline.ts` instead of `Timeline.tsx`, and the desktop build breaks on those platforms only.
	it('never differ only by case or extension within a folder', () => {
		const files = execFileSync('git', ['ls-files', '*.ts', '*.tsx', '*.js', '*.mjs'], { cwd: ROOT, encoding: 'utf8' })
			.split('\n')
			.filter((f) => f !== '' && !f.endsWith('.d.ts'));
		const seen = new Map<string, string>();
		const clashes: string[] = [];
		for (const file of files) {
			const key = file.replace(/\.(test\.)?[cm]?[jt]sx?$/, '$1').toLowerCase();
			const other = seen.get(key);
			if (other !== undefined) clashes.push(`${other} and ${file}`);
			else seen.set(key, file);
		}
		expect(clashes).toEqual([]);
	});
});
