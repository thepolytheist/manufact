import { parseArgs, run } from './cli';

try {
	console.log(run(parseArgs(process.argv.slice(2))));
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
}
