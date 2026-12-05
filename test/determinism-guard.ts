// Runs sim-core's determinism lint rules (biome.json override + biome/no-math-random.grit)
// against code snippets, so the rules themselves are regression-tested.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..');
const BIOME = join(ROOT, 'node_modules/@biomejs/biome/bin/biome');

/** Diagnostic categories that mean "this breaks sim-core determinism". */
const DETERMINISM_RULES = new Set(['plugin', 'lint/style/noRestrictedGlobals', 'lint/style/noRestrictedImports']);

interface BiomeDiagnostic {
	category: string;
	location: { path?: string | { file: string } };
}

function diagnosticPath(d: BiomeDiagnostic): string | undefined {
	const p = d.location.path;
	return typeof p === 'string' ? p : p?.file;
}

/** Run `biome lint` with the given arguments in `cwd` and return its JSON diagnostics. */
export function biomeLint(cwd: string, args: readonly string[]): BiomeDiagnostic[] {
	const res = spawnSync(process.execPath, [BIOME, 'lint', '--reporter=json', '--max-diagnostics=none', ...args], {
		cwd,
		encoding: 'utf8'
	});
	if (!res.stdout) throw new Error(`biome produced no report: ${res.stderr}`);
	return (JSON.parse(res.stdout) as { diagnostics: BiomeDiagnostic[] }).diagnostics;
}

/**
 * Lints each snippet as if it were a file in `packages/sim-core/src` and returns, per snippet,
 * the determinism rules it breaks. Syntax errors throw: a fixture that doesn't parse proves nothing.
 *
 * The snippets go into a throwaway project that copies the repo's Biome config, because Biome
 * only reports per-rule diagnostics for files on disk, not for stdin.
 */
export function determinismViolations(snippets: readonly string[]): string[][] {
	const dir = mkdtempSync(join(tmpdir(), 'manufact-guard-'));
	try {
		const config = JSON.parse(readFileSync(join(ROOT, 'biome.json'), 'utf8'));
		delete config.$schema;
		config.vcs = { enabled: false };
		config.files = { includes: ['**'] };
		writeFileSync(join(dir, 'biome.json'), JSON.stringify(config));
		cpSync(join(ROOT, 'biome'), join(dir, 'biome'), { recursive: true });
		const src = join(dir, 'packages/sim-core/src');
		mkdirSync(src, { recursive: true });
		for (const [i, code] of snippets.entries()) writeFileSync(join(src, `case${i}.ts`), code);

		const found = snippets.map((): string[] => []);
		for (const d of biomeLint(dir, ['packages'])) {
			const file = diagnosticPath(d) ?? '';
			const index = Number(/case(\d+)\.ts$/.exec(file)?.[1]);
			if (d.category.startsWith('parse')) throw new Error(`fixture ${index} does not parse: ${snippets[index]}`);
			if (DETERMINISM_RULES.has(d.category)) found[index]?.push(d.category);
		}
		return found;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
