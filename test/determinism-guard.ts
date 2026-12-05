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
 * Regex literals are told apart from division by the token before the `/`.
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
		} else if (ch === '/' && startsRegex(out)) {
			const stop = endOfRegex(source, i);
			out += source.slice(i, stop);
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

/**
 * True if a `/` at this point begins a regex literal rather than a division: the code before
 * it (comments already blanked) ends in an operator, an opening bracket, a keyword such as
 * `return`, or nothing at all, so no value precedes the slash.
 */
function startsRegex(codeBefore: string): boolean {
	const tail = codeBefore.trimEnd();
	if (tail === '') return true;
	if (/[([{,;:=!&|?+\-*%<>~^]$/.test(tail)) return true;
	return /(^|[^\w$.])(return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(tail);
}

/** Index just past the regex literal (and its flags) that starts at `start`. */
function endOfRegex(source: string, start: number): number {
	let j = start + 1;
	let inClass = false;
	while (j < source.length && source[j] !== '\n') {
		const c = source[j];
		if (c === '\\') {
			j += 2;
			continue;
		}
		if (c === '[') inClass = true;
		else if (c === ']') inClass = false;
		else if (c === '/' && !inClass) break;
		j++;
	}
	j++;
	while (j < source.length && /[a-z]/i.test(source[j]!)) j++;
	return Math.min(j, source.length);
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
