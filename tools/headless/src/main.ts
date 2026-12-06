import { readFileSync } from 'node:fs';
import { parseArgs, parseCommandLog, readScenario, run, scenarioFromFlags } from './cli';

try {
	const opts = parseArgs(process.argv.slice(2));
	const replay = opts.commands ? parseCommandLog(readFileSync(opts.commands, 'utf8')) : [];
	const scenario = opts.scenario ? readScenario(readFileSync(opts.scenario, 'utf8'), opts.scenario) : scenarioFromFlags(opts);
	console.log(JSON.stringify(run(opts, replay, scenario)));
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
}
