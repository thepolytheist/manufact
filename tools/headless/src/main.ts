import { readFileSync } from 'node:fs';
import { parseArgs, parseCommandLog, run } from './cli';

try {
	const opts = parseArgs(process.argv.slice(2));
	const replay = opts.commands ? parseCommandLog(readFileSync(opts.commands, 'utf8')) : [];
	console.log(JSON.stringify(run(opts, replay)));
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
}
