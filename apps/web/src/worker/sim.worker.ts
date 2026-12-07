/**
 * The simulation worker: a thin shell around `Runner`. Messages go to the runner, and a timer
 * loop lets it run ticks and post what is due. Everything worth testing lives in
 * `@manufact/runner`, which the sidecar hosts too.
 */
import { gzipCodec, Runner } from '@manufact/runner';

/** Wall ms between loops. The runner paces ticks itself; this only bounds how stale a frame gets. */
const LOOP_MS = 8;

const scope = self as unknown as Worker;
const runner = new Runner({
	post: (message, transfer) => scope.postMessage(message, transfer ?? []),
	now: () => performance.now(),
	codec: gzipCodec
});

scope.onmessage = (event: MessageEvent) => runner.handle(event.data);

function loop(): void {
	// Always schedule the next pass, so the worker keeps answering and a later load runs again.
	try {
		runner.loop();
	} finally {
		setTimeout(loop, LOOP_MS);
	}
}
loop();
