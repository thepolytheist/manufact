/**
 * The page's end of the sidecar: a `WorkerLike` over a WebSocket, so the bridge talks to a sim in
 * another process exactly as it talks to its Web Worker. Messages travel in the wire format, which
 * rebuilds the typed arrays a worker would have sent.
 *
 * Nothing is sent until the sidecar has greeted the page with a matching `hello` (same engine and
 * protocol) and the page has greeted it back, so a sidecar from another build never starts a run.
 */
import { decodeWire, encodeWire, hello, helloProblem } from '@manufact/protocol';
import type { WorkerLike } from './bridge';

/** What the page needs of a WebSocket, so tests can stand in for one. */
export interface SocketLike {
	binaryType: string;
	readonly readyState: number;
	onopen: ((event: Event) => void) | null;
	onmessage: ((event: MessageEvent) => void) | null;
	onclose: ((event: CloseEvent) => void) | null;
	onerror: ((event: Event) => void) | null;
	send(data: Uint8Array): void;
	close(): void;
}

const OPEN = 1;
/** How long an open sidecar has to greet the page. One from before the handshake never does. */
export const HELLO_TIMEOUT_MS = 5000;

/** Runs `f` after `ms`; returns what cancels it. Tests pass their own. */
export type Wait = (f: () => void, ms: number) => () => void;
const wait: Wait = (f, ms) => {
	const id = setTimeout(f, ms);
	return () => clearTimeout(id);
};

export class SocketWorker implements WorkerLike {
	onmessage: ((event: MessageEvent) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: ((event: MessageEvent) => void) | null = null;
	private readonly socket: SocketLike;
	/** Sent before the handshake finished: they go out, in order, once it does. */
	private queue: Uint8Array[] = [];
	private opened = false;
	private greeted = false;
	private ended = false;
	private cancelWait: (() => void) | null = null;

	constructor(
		readonly url: string,
		make: (url: string) => SocketLike = (u) => new WebSocket(u) as unknown as SocketLike,
		after: Wait = wait
	) {
		const peer = `the simulation sidecar at ${url}`;
		this.socket = make(url);
		this.socket.binaryType = 'arraybuffer';
		this.socket.onopen = () => {
			this.opened = true;
			this.cancelWait = after(() => this.fail(helloProblem(undefined, peer) as string), HELLO_TIMEOUT_MS);
		};
		this.socket.onmessage = (event) => {
			if (this.ended) return;
			let data: unknown;
			try {
				data = decodeWire(new Uint8Array(event.data as ArrayBuffer));
			} catch {
				if (this.greeted) this.onmessageerror?.(event);
				else this.fail(helloProblem(undefined, peer) as string);
				return;
			}
			if (!this.greeted) {
				const problem = helloProblem(data, peer);
				if (problem) return this.fail(problem);
				this.greeted = true;
				this.cancelWait?.();
				this.socket.send(encodeWire(hello()));
				for (const bytes of this.queue) this.socket.send(bytes);
				this.queue = [];
				return;
			}
			this.onmessage?.({ data } as MessageEvent);
		};
		// A failed socket fires error, then close: report once, from close, where the reason is known.
		this.socket.onclose = () => {
			if (this.ended) return;
			this.ended = true;
			this.cancelWait?.();
			const message = this.opened
				? `the connection to the simulation sidecar at ${url} closed`
				: `can't reach the simulation sidecar at ${url}; is it running (pnpm sidecar)?`;
			this.onerror?.({ message } as ErrorEvent);
		};
	}

	postMessage(message: unknown): void {
		if (this.ended) return;
		const bytes = encodeWire(message);
		if (this.greeted && this.socket.readyState === OPEN) this.socket.send(bytes);
		else this.queue.push(bytes);
	}

	/** Gives up on a sidecar this page can't use: reported once, and the socket closed. */
	private fail(message: string): void {
		if (this.ended) return;
		this.ended = true;
		this.cancelWait?.();
		this.queue = [];
		this.onerror?.({ message } as ErrorEvent);
		this.socket.close();
	}

	terminate(): void {
		this.ended = true;
		this.cancelWait?.();
		this.socket.close();
	}
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The sidecar the URL asks for (`?sim=ws://127.0.0.1:8787`), if any. Only a plain `ws://` address
 * on this machine is accepted: a link can't point the page at someone else's server.
 */
export function simTarget(search: string): { url: string | null; problem: string | null } {
	const raw = new URLSearchParams(search).get('sim');
	if (raw === null || raw === '') return { url: null, problem: null };
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return { url: null, problem: `Ignored sim=${raw}: not an address.` };
	}
	if (
		url.protocol !== 'ws:' ||
		!LOOPBACK.has(url.hostname) ||
		url.username ||
		url.password ||
		(url.pathname !== '/' && url.pathname !== '') ||
		url.search ||
		url.hash
	)
		return { url: null, problem: `Ignored sim=${raw}: the sidecar must be a ws:// address on this machine, like ws://127.0.0.1:8787.` };
	return { url: `ws://${url.host}`, problem: null };
}

/** What the desktop app tells the page before it loads (an initialization script sets it). */
export interface DesktopInfo {
	/** The bundled sidecar's address, once it is running. */
	sidecar?: string;
}

declare global {
	interface Window {
		__MANUFACT__?: DesktopInfo;
	}
}

/**
 * The sidecar the page could switch to: the one in use, one the desktop app started, or one this tab
 * used before (`remembered`, kept across the reload that switches to the worker, so it can switch
 * back). Each is checked like `?sim=`.
 */
export function availableSidecar(search: string, info: DesktopInfo | undefined, remembered: string | null = null): string | null {
	const inUse = simTarget(search).url;
	if (inUse) return inUse;
	const check = (offered: unknown) => (typeof offered === 'string' ? simTarget(`?sim=${encodeURIComponent(offered)}`).url : null);
	return check(info?.sidecar) ?? check(remembered);
}

/** Where a tab keeps the sidecar it last used (`sessionStorage`). */
export const REMEMBERED_SIDECAR = 'manufact.sidecar';

/** The page's address with the engine switched: `sim` set to the sidecar, or cleared for the Web Worker. */
export function engineSearch(search: string, sidecar: string | null): string {
	const params = new URLSearchParams(search);
	if (sidecar) params.set('sim', sidecar);
	else params.delete('sim');
	const query = params.toString();
	return query === '' ? '' : `?${query}`;
}
