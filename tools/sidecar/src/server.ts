/**
 * The sidecar: the same `Runner` the page's Web Worker hosts, in its own process, serving the page
 * over a local WebSocket. Each connection gets its own runner, as each page gets its own worker;
 * messages travel in the wire format (`encodeWire`/`decodeWire`), so the page's bridge sees exactly
 * what a worker would send.
 *
 * It only listens on 127.0.0.1, and only accepts pages from a loopback or Tauri origin (plus any
 * given with `allowOrigins`): a site open in another tab can't drive it.
 *
 * Each connection starts with a handshake (`hello`, see the protocol's handshake.ts): the sidecar
 * greets first, and serves a page only once the page's greeting shows the same engine and protocol.
 */
import type { IncomingMessage } from 'node:http';
import { performance } from 'node:perf_hooks';
import { decodeWire, encodeWire, HELLO_TIMEOUT_MS, hello, helloProblem, type WorkerMessage } from '@manufact/protocol';
import { gzipCodec, Runner, type RunnerOptions } from '@manufact/runner';
import { type RawData, type WebSocket, WebSocketServer } from 'ws';

/** Wall ms between loops, as in the worker. */
export const LOOP_MS = 8;
/** Past this many bytes waiting to go out, frames and overlays are skipped: a newer one follows. */
export const MAX_BUFFERED = 4 * 1024 * 1024;
/** The largest message a page may send (a big replay file). */
export const MAX_PAYLOAD = 256 * 1024 * 1024;
/** Pages served at once, each with its own runner. */
export const MAX_CONNECTIONS = 8;

export interface SidecarOptions {
	/** 0 picks a free port. */
	port?: number;
	/** Exact origins accepted besides the loopback and Tauri ones, e.g. `https://example.github.io`. */
	allowOrigins?: readonly string[];
	runner?: RunnerOptions;
	log?: (line: string) => void;
	/** The largest message a page may send; default `MAX_PAYLOAD`. */
	maxPayload?: number;
	/** Pages served at once; default `MAX_CONNECTIONS`. Past it, a connection is refused. */
	maxConnections?: number;
	/** How long a page has to greet the sidecar; default `HELLO_TIMEOUT_MS`. */
	helloTimeoutMs?: number;
}

export interface Sidecar {
	url: string;
	port: number;
	/** Open connections, each with its own runner. */
	readonly connections: number;
	close(): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether a page at `origin` may connect. No origin means a local program, not a browser page. */
export function originAllowed(origin: string | undefined, extra: readonly string[] = []): boolean {
	if (origin === undefined) return true;
	if (extra.includes(origin)) return true;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	if (url.protocol === 'tauri:') return url.hostname === 'localhost';
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
	return LOOPBACK_HOSTS.has(url.hostname) || url.hostname === 'tauri.localhost';
}

export function startSidecar(options: SidecarOptions = {}): Promise<Sidecar> {
	const log = options.log ?? (() => {});
	const allow = options.allowOrigins ?? [];
	const maxConnections = options.maxConnections ?? MAX_CONNECTIONS;
	let open = 0;
	const server = new WebSocketServer({
		host: '127.0.0.1',
		port: options.port ?? 8787,
		maxPayload: options.maxPayload ?? MAX_PAYLOAD,
		verifyClient: ({ origin, req }: { origin: string; req: IncomingMessage }) => {
			const header = req.headers.origin === undefined ? undefined : origin;
			if (!originAllowed(header, allow)) {
				log(`refused a connection from ${header}`);
				return false;
			}
			if (open >= maxConnections) {
				log(`refused a connection: already serving ${maxConnections}`);
				return false;
			}
			return true;
		}
	});
	server.on('connection', (socket) => {
		open++;
		// A bad frame (say, one over the size limit) is reported here, and ws closes that socket.
		// Without a listener Node would throw, ending every other page's run with it.
		socket.on('error', (error) => log(`connection error: ${error.message}`));
		const stop = serve(socket, options.runner, log, options.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
		socket.on('close', () => {
			open--;
			stop();
		});
	});
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.once('listening', () => {
			server.off('error', reject);
			const address = server.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			resolve({
				url: `ws://127.0.0.1:${port}`,
				port,
				get connections() {
					return open;
				},
				close: () =>
					new Promise<void>((done) => {
						for (const client of server.clients) client.terminate();
						server.close(() => done());
					})
			});
		});
	});
}

/** Runs one page's sim on `socket`. Returns what stops it. */
function serve(socket: WebSocket, options: RunnerOptions | undefined, log: (line: string) => void, helloTimeoutMs: number): () => void {
	const send = (message: WorkerMessage) => {
		if (socket.readyState !== socket.OPEN) return;
		// Poses and overlays are superseded by the next ones: skip them while the page is behind.
		if ((message.type === 'frame' || message.type === 'overlay') && socket.bufferedAmount > MAX_BUFFERED) return;
		socket.send(encodeWire(message));
	};
	const runner = new Runner({ post: send, now: () => performance.now(), codec: gzipCodec }, options);
	// Greet first; nothing the page sends reaches the runner until its own greeting matches. A page
	// that sends anything else first, or nothing in time, is refused, and the connection ignored after.
	socket.send(encodeWire(hello()));
	let greeted = false;
	let refused = false;
	const refuse = (problem: string) => {
		refused = true;
		if (deadline) clearTimeout(deadline);
		// JSON-quoted, so text the page sent can't break the log into lines of its own.
		log(`refused a page: ${JSON.stringify(problem)}`);
		send({ type: 'error', message: problem, fatal: true });
		socket.close();
	};
	let deadline: ReturnType<typeof setTimeout> | null = setTimeout(
		() => refuse(helloProblem(undefined, 'the page') as string),
		helloTimeoutMs
	);
	socket.on('message', (data: RawData, isBinary: boolean) => {
		if (refused) return;
		let message: unknown;
		try {
			if (!isBinary) throw new TypeError('expected a binary message');
			message = decodeWire(bytesOf(data));
		} catch (error) {
			if (!greeted) return refuse(helloProblem(undefined, 'the page') as string);
			send({
				type: 'error',
				message: `a message from the page could not be read: ${error instanceof Error ? error.message : String(error)}`
			});
			return;
		}
		if (!greeted) {
			const problem = helloProblem(message, 'the page');
			if (problem) return refuse(problem);
			greeted = true;
			if (deadline) clearTimeout(deadline);
			deadline = null;
			return;
		}
		guard(() => runner.handle(message));
	});
	// The runner reports what goes wrong to the page itself; anything that still escapes is logged,
	// not thrown: in Node an exception from a timer would end the whole process.
	const guard = (f: () => void) => {
		try {
			f();
		} catch (error) {
			log(`runner error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
		}
	};
	let timer: ReturnType<typeof setTimeout> | null = null;
	const loop = () => {
		// Always schedule the next pass, as the worker does, so a later load runs again.
		guard(() => runner.loop());
		timer = setTimeout(loop, LOOP_MS);
	};
	loop();
	return () => {
		if (deadline) clearTimeout(deadline);
		if (timer) clearTimeout(timer);
		timer = null;
	};
}

function bytesOf(data: RawData): Uint8Array {
	if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
