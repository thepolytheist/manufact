import { readFileSync } from 'node:fs';
import { inputPath, main } from './cli';

process.exitCode = main(process.argv.slice(2), {
	// `pnpm headless` runs in tools/headless; paths are meant from where pnpm was started.
	readFile: (path) => readFileSync(inputPath(path, process.env.INIT_CWD, process.cwd()), 'utf8'),
	out: (line) => console.log(line),
	err: (line) => console.error(line)
});
