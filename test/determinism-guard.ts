// Finds APIs that would make sim-core nondeterministic or tie it to a platform. Used by
// determinism-guard.test.ts; Biome separately bans the Date/performance/crypto globals.

const NODE_SPECIFIER = String.raw`['"\`]node:[\w/]+['"\`]`;

export const BANNED: readonly (readonly [RegExp, string])[] = [
	[/\bMath\.random\b/, 'Math.random (use the seeded PRNG)'],
	[/\bDate\b/, 'Date (use the sim clock)'],
	[/\bperformance\.now\b/, 'performance.now (use the sim clock)'],
	[/\bsetTimeout\b|\bsetInterval\b/, 'timers (the sim is stepped, not scheduled)'],
	// `from 'node:x'`, side-effect `import 'node:x'`, dynamic `import('node:x')` and `require('node:x')`.
	[
		new RegExp(String.raw`\bfrom\s+${NODE_SPECIFIER}|\bimport\s+${NODE_SPECIFIER}|\b(import|require)\s*\(\s*${NODE_SPECIFIER}`),
		'Node built-ins (sim-core runs in a browser worker)'
	]
];

/** Returns one "line N uses X" message per banned API found, skipping comment lines. */
export function findViolations(source: string): string[] {
	const out: string[] = [];
	source.split('\n').forEach((line, i) => {
		if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
		for (const [re, what] of BANNED) if (re.test(line)) out.push(`line ${i + 1} uses ${what}`);
	});
	return out;
}
