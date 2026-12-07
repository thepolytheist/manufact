import {
	decodeWire,
	encodeWire,
	type HelloMessage,
	hello,
	isHello,
	isWorkerMessage,
	presetScenario,
	type WorkerMessage
} from '@manufact/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { originAllowed, type Sidecar, startSidecar } from './server';

let sidecar: Sidecar | null = null;
afterEach(async () => {
	await sidecar?.close();
	sidecar = null;
});

/**
 * A page's end of the socket: what it received, and a way to wait for a message. It answers the
 * sidecar's greeting with `greeting` (this build's by default), or with nothing when it is null.
 */
function connect(url: string, origin?: string, greeting: unknown = hello()) {
	const socket = new WebSocket(url, origin ? { origin } : {});
	const received: WorkerMessage[] = [];
	let greeted: HelloMessage | null = null;
	// Settles once the page has answered the sidecar's greeting; send nothing before. Never settles for a null greeting.
	let answered: () => void = () => {};
	const handshaken = new Promise<void>((resolve) => {
		answered = resolve;
	});
	const waiters: { test: (m: WorkerMessage) => boolean; done: (m: WorkerMessage) => void }[] = [];
	socket.on('message', (data: Buffer) => {
		const decoded = decodeWire(new Uint8Array(data));
		if (isHello(decoded)) {
			greeted = decoded;
			if (greeting !== null) {
				socket.send(encodeWire(greeting));
				answered();
			}
			return;
		}
		const message = decoded as WorkerMessage;
		received.push(message);
		for (const w of [...waiters])
			if (w.test(message)) {
				waiters.splice(waiters.indexOf(w), 1);
				w.done(message);
			}
	});
	const opened = new Promise<void>((resolve, reject) => {
		socket.once('open', () => resolve());
		socket.once('error', reject);
		socket.once('unexpected-response', (_req, res) => reject(new Error(`refused with ${res.statusCode}`)));
	});
	const next = <T extends WorkerMessage['type']>(type: T, test: (m: Extract<WorkerMessage, { type: T }>) => boolean = () => true) =>
		new Promise<Extract<WorkerMessage, { type: T }>>((done) => {
			const found = received.find((m) => m.type === type && test(m as Extract<WorkerMessage, { type: T }>));
			if (found) return done(found as Extract<WorkerMessage, { type: T }>);
			waiters.push({
				test: (m) => m.type === type && test(m as Extract<WorkerMessage, { type: T }>),
				done: done as (m: WorkerMessage) => void
			});
		});
	const send = (run: number, command: unknown) => socket.send(encodeWire({ run, command }));
	return { socket, received, opened, handshaken, next, send, greeting: () => greeted };
}

describe('sidecar', () => {
	it('runs a floor for a page: ready, then frames and diffs a Worker would send', { timeout: 30_000 }, async () => {
		sidecar = await startSidecar({ port: 0 });
		expect(sidecar.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
		const page = connect(sidecar.url, 'http://localhost:5173');
		await page.handshaken;
		page.send(1, { type: 'load', scenario: presetScenario('small') });
		const ready = await page.next('ready');
		expect(ready.scenario.floor.preset).toBe('small');
		// The sidecar greeted first, with its build's versions.
		expect(page.greeting()).toEqual(hello());
		const frame = await page.next('frame', (f) => f.tick > 5);
		expect(frame.robots).toBeInstanceOf(Float32Array);
		expect(frame.robots.length).toBeGreaterThan(0);
		await page.next('diff');
		// Everything that came over the socket passes the page's own guard.
		expect(page.received.every((m) => isWorkerMessage(m))).toBe(true);
		expect(page.received.filter((m) => m.type === 'error')).toEqual([]);
		// A command meant for an earlier run is dropped, as in the worker: the run doesn't pause.
		page.send(0, { type: 'pause' });
		const later = await page.next('frame', (f) => f.tick > frame.tick + 5);
		expect(later.paused).toBe(false);
		// A command for this run reaches it.
		page.send(1, { type: 'pause' });
		await page.next('frame', (f) => f.paused);
		page.socket.close();
	});

	it('refuses a page from another build, or one that does not greet, before running anything', { timeout: 30_000 }, async () => {
		const log: string[] = [];
		sidecar = await startSidecar({ port: 0, log: (line) => log.push(line) });
		for (const [greeting, why] of [
			[{ ...hello(), engineVersion: '0.0.1' }, /the page runs engine 0\.0\.1/],
			[{ run: 1, command: { type: 'load', scenario: presetScenario('small') } }, /older build/]
		] as const) {
			const page = connect(sidecar.url, undefined, greeting);
			await page.opened;
			const closed = new Promise((resolve) => page.socket.once('close', resolve));
			const error = await page.next('error');
			expect(error).toEqual({ type: 'error', message: expect.stringMatching(why), fatal: true });
			await closed;
			expect(page.received.filter((m) => m.type !== 'error')).toEqual([]);
		}
		expect(log).toEqual([expect.stringMatching(/^refused a page: "/), expect.stringMatching(/^refused a page: "/)]);
	});

	it('refuses a page that sends something unreadable first, or nothing in time, and ignores it after', { timeout: 30_000 }, async () => {
		const log: string[] = [];
		sidecar = await startSidecar({ port: 0, helloTimeoutMs: 200, log: (line) => log.push(line) });
		const refusedFor = async (first: (page: ReturnType<typeof connect>) => void) => {
			const page = connect(sidecar?.url as string, undefined, null);
			await page.opened;
			first(page);
			const error = await page.next('error');
			// A greeting and a command sent after the refusal reach nothing.
			page.socket.send(encodeWire(hello()));
			page.send(1, { type: 'load', scenario: presetScenario('small') });
			await new Promise((resolve) => page.socket.once('close', resolve));
			expect(page.received).toEqual([error]);
			return error;
		};
		expect(await refusedFor((p) => p.socket.send('{"type":"hello"}'))).toEqual({
			type: 'error',
			message: expect.stringMatching(/older build/),
			fatal: true
		});
		expect(await refusedFor((p) => p.socket.send(new Uint8Array([1, 2, 3])))).toMatchObject({ fatal: true });
		expect(await refusedFor(() => {})).toMatchObject({ message: expect.stringMatching(/didn't say which version/), fatal: true });
		expect(log).toHaveLength(3);
		// Each refusal is one log line, whatever the page sent.
		for (const line of log) expect(line).not.toMatch(/\n/);
	});

	it('gives each page its own run, and stops a run when its page goes', { timeout: 30_000 }, async () => {
		sidecar = await startSidecar({ port: 0 });
		const a = connect(sidecar.url);
		const b = connect(sidecar.url);
		await Promise.all([a.handshaken, b.handshaken]);
		a.send(1, { type: 'load', scenario: presetScenario('small') });
		await a.next('frame', (f) => f.tick > 0);
		expect(sidecar.connections).toBe(2);
		// b loaded nothing, so it hears nothing about a's floor.
		expect(b.received.filter((m) => m.type === 'ready')).toEqual([]);
		const closed = new Promise((resolve) => a.socket.once('close', resolve));
		a.socket.close();
		await closed;
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(sidecar.connections).toBe(1);
		b.socket.close();
	});

	it('answers a message it cannot read with an error, and carries on', { timeout: 30_000 }, async () => {
		sidecar = await startSidecar({ port: 0 });
		const page = connect(sidecar.url);
		await page.handshaken;
		page.socket.send('{"run":1}');
		page.socket.send(new Uint8Array([1, 2, 3]));
		await page.next('error', (e) => /not a wire message/.test(e.message));
		expect(page.received.filter((m) => m.type === 'error').map((m) => (m as { message: string }).message)).toEqual([
			expect.stringMatching(/could not be read: expected a binary message/),
			expect.stringMatching(/could not be read: not a wire message/)
		]);
		page.send(1, { type: 'load', scenario: presetScenario('small') });
		await page.next('ready');
		page.socket.close();
	});

	it('survives a frame over the size limit: only that page is cut off', { timeout: 30_000 }, async () => {
		const log: string[] = [];
		sidecar = await startSidecar({ port: 0, maxPayload: 1024, log: (line) => log.push(line) });
		const bystander = connect(sidecar.url);
		const offender = connect(sidecar.url);
		await Promise.all([bystander.handshaken, offender.handshaken]);
		bystander.send(1, { type: 'load', scenario: presetScenario('small') });
		const before = await bystander.next('frame', (f) => f.tick > 0);
		const cut = new Promise<number>((resolve) => offender.socket.once('close', (code: number) => resolve(code)));
		offender.socket.send(new Uint8Array(2048));
		expect(await cut).toBe(1009); // message too big
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(log).toEqual([expect.stringMatching(/^connection error: .*payload/i)]);
		await bystander.next('frame', (f) => f.tick > before.tick + 5);
		const newcomer = connect(sidecar.url);
		await newcomer.opened;
		newcomer.socket.close();
		bystander.socket.close();
	});

	it('serves at most maxConnections pages at once', { timeout: 30_000 }, async () => {
		const log: string[] = [];
		sidecar = await startSidecar({ port: 0, maxConnections: 1, log: (line) => log.push(line) });
		const first = connect(sidecar.url);
		await first.opened;
		await expect(connect(sidecar.url).opened).rejects.toThrow(/refused with 401/);
		expect(log).toEqual(['refused a connection: already serving 1']);
		const closed = new Promise((resolve) => first.socket.once('close', resolve));
		first.socket.close();
		await closed;
		await new Promise((resolve) => setTimeout(resolve, 50));
		const next = connect(sidecar.url);
		await next.opened;
		next.socket.close();
	});

	it('refuses a page from another site', { timeout: 30_000 }, async () => {
		const refused: string[] = [];
		sidecar = await startSidecar({ port: 0, log: (line) => refused.push(line), allowOrigins: ['https://example.github.io'] });
		await expect(connect(sidecar.url, 'https://evil.example').opened).rejects.toThrow(/refused with 401/);
		expect(refused).toEqual(['refused a connection from https://evil.example']);
		const listed = connect(sidecar.url, 'https://example.github.io');
		await listed.opened;
		listed.socket.close();
	});
});

describe('originAllowed', () => {
	it('accepts loopback and Tauri pages, and local programs with no origin', () => {
		for (const origin of [
			undefined,
			'http://localhost:5173',
			'http://127.0.0.1:4173',
			'https://localhost',
			'http://[::1]:8080',
			'tauri://localhost',
			'http://tauri.localhost',
			'https://tauri.localhost'
		])
			expect(originAllowed(origin), String(origin)).toBe(true);
	});

	it('refuses everything else', () => {
		for (const origin of [
			'null',
			'https://evil.example',
			'http://localhost.evil.example',
			'tauri://evil',
			'file://',
			'ws://localhost:1',
			'http://10.0.0.1'
		])
			expect(originAllowed(origin), origin).toBe(false);
		expect(originAllowed('https://evil.example', ['https://evil.example'])).toBe(true);
	});
});
