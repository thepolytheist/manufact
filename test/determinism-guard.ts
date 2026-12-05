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

/**
 * Blanks out comments so only code is scanned, keeping newlines so line numbers stay right.
 * A small lexer rather than regexes: it tracks string, template-literal and comment context,
 * so `'//'` in a string or `/*` inside a line comment can't hide code. String contents are
 * kept, because import specifiers such as `'node:fs'` are strings the guard must see.
 * Regex literals are not recognised; a `//` or `/*` inside one would be taken as a comment.
 */
export function stripComments(source: string): string {
	let out = '';
	let i = 0;
	// Each entry is a `${` nesting depth for an enclosing template literal.
	const templates: number[] = [];
	let braceDepth = 0;
	const blank = (text: string) => text.replace(/[^\n]/g, ' ');

	while (i < source.length) {
		const ch = source[i]!;
		const next = source[i + 1];
		if (ch === '/' && next === '/') {
			const endOfLine = source.indexOf('\n', i);
			const stop = endOfLine === -1 ? source.length : endOfLine;
			out += blank(source.slice(i, stop));
			i = stop;
		} else if (ch === '/' && next === '*') {
			const close = source.indexOf('*/', i + 2);
			const stop = close === -1 ? source.length : close + 2;
			out += blank(source.slice(i, stop));
			i = stop;
		} else if (ch === "'" || ch === '"') {
			const stop = endOfQuoted(source, i, ch);
			out += source.slice(i, stop);
			i = stop;
		} else if (ch === '`' || (ch === '}' && templates.at(-1) === braceDepth)) {
			// Start of a template literal, or the `}` closing a `${...}` that resumes one.
			if (ch === '}') templates.pop();
			let j = i + 1;
			while (j < source.length && source[j] !== '`' && !(source[j] === '$' && source[j + 1] === '{')) j += source[j] === '\\' ? 2 : 1;
			if (source[j] === '$') {
				templates.push(braceDepth);
				j += 2;
			} else {
				j += 1;
			}
			out += source.slice(i, j);
			i = j;
		} else {
			if (ch === '{') braceDepth++;
			else if (ch === '}') braceDepth--;
			out += ch;
			i++;
		}
	}
	return out;
}

/** Index just past the string literal opened by `quote` at `start` (or the end of its line). */
function endOfQuoted(source: string, start: number, quote: string): number {
	let j = start + 1;
	while (j < source.length && source[j] !== quote && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
	return Math.min(j + 1, source.length);
}

/** Returns one "line N uses X" message per banned API found in code (comments are ignored). */
export function findViolations(source: string): string[] {
	const out: string[] = [];
	stripComments(source)
		.split('\n')
		.forEach((line, i) => {
			for (const [re, what] of BANNED) if (re.test(line)) out.push(`line ${i + 1} uses ${what}`);
		});
	return out;
}
