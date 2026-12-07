/**
 * `pnpm sidecar [--port 8787] [--allow-origin URL]… [--max-connections 8] [--exit-with-stdin]`: serves the simulation
 * on ws://127.0.0.1:<port>. Open the web app with `?sim=ws://127.0.0.1:<port>` to use it.
 * Prints one JSON line, `{"listening": "ws://127.0.0.1:<port>"}`, once it is ready.
 */
import { parseArgs, usage } from './cli';
import { startSidecar } from './server';

let options: ReturnType<typeof parseArgs>;
try {
	options = parseArgs(process.argv.slice(2));
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	console.error(usage);
	process.exit(2);
}

const sidecar = await startSidecar({
	port: options.port,
	allowOrigins: options.allowOrigins,
	maxConnections: options.maxConnections,
	log: (line) => console.error(line)
});
console.log(JSON.stringify({ listening: sidecar.url }));

const quit = () => {
	void sidecar.close().then(() => process.exit(0));
};
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
// Started by the desktop app with a pipe on stdin: when the app goes, for any reason, so does this.
if (options.exitWithStdin) {
	process.stdin.on('end', quit);
	process.stdin.on('close', quit);
	process.stdin.resume();
}
