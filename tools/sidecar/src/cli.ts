/** The sidecar's command line. */

export interface SidecarArgs {
	port: number;
	allowOrigins: string[];
	exitWithStdin: boolean;
	maxConnections: number;
}

export const usage =
	'usage: sidecar [--port N (0 picks a free one; default 8787)] [--allow-origin URL]... [--max-connections N (default 8)] [--exit-with-stdin]';

export function parseArgs(argv: readonly string[]): SidecarArgs {
	const out: SidecarArgs = { port: 8787, allowOrigins: [], exitWithStdin: false, maxConnections: 8 };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const value = () => {
			const v = argv[++i];
			if (v === undefined || v.startsWith('--')) throw new RangeError(`${arg} needs a value`);
			return v;
		};
		if (arg === '--port') {
			const v = value();
			const port = Number(v);
			if (v.trim() === '' || !Number.isInteger(port) || port < 0 || port > 65535)
				throw new RangeError(`--port must be 0 to 65535, not ${v}`);
			out.port = port;
		} else if (arg === '--allow-origin') {
			const v = value();
			let url: URL;
			try {
				url = new URL(v);
			} catch {
				throw new RangeError(`--allow-origin must be an origin like https://example.com, not ${v}`);
			}
			if (url.origin !== v) throw new RangeError(`--allow-origin must be an origin like ${url.origin}, not ${v}`);
			out.allowOrigins.push(v);
		} else if (arg === '--max-connections') {
			const v = value();
			const n = Number(v);
			if (v.trim() === '' || !Number.isSafeInteger(n) || n < 1)
				throw new RangeError(`--max-connections must be a positive integer, not ${v}`);
			out.maxConnections = n;
		} else if (arg === '--exit-with-stdin') {
			out.exitWithStdin = true;
		} else {
			throw new RangeError(`unknown option ${arg}`);
		}
	}
	return out;
}
