import { decodeWire, encodeWire } from '@manufact/protocol';
import { describe, expect, it } from 'vitest';
import { availableSidecar, engineSearch, type SocketLike, SocketWorker, simTarget } from './socket';

class FakeSocket implements SocketLike {
	binaryType = 'blob';
	readyState = 0;
	sent: Uint8Array[] = [];
	closed = false;
	onopen: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	send(data: Uint8Array) {
		this.sent.push(data);
	}
	close() {
		this.closed = true;
	}
	open() {
		this.readyState = 1;
		this.onopen?.({} as Event);
	}
	receive(bytes: Uint8Array) {
		this.onmessage?.({ data: bytes.slice().buffer } as MessageEvent);
	}
	drop() {
		this.readyState = 3;
		this.onerror?.({} as Event);
		this.onclose?.({} as CloseEvent);
	}
}

function setup() {
	let socket: FakeSocket | null = null;
	const worker = new SocketWorker('ws://127.0.0.1:8787', () => {
		socket = new FakeSocket();
		return socket;
	});
	const fake = socket as unknown as FakeSocket;
	const got: unknown[] = [];
	const errors: string[] = [];
	let unreadable = 0;
	worker.onmessage = (e) => got.push(e.data);
	worker.onerror = (e) => errors.push(e.message);
	worker.onmessageerror = () => unreadable++;
	return { worker, fake, got, errors, unreadable: () => unreadable };
}

describe('SocketWorker', () => {
	it('asks for binary messages, and sends what was posted before the socket opened once it does', () => {
		const { worker, fake } = setup();
		expect(fake.binaryType).toBe('arraybuffer');
		worker.postMessage({ run: 1, command: { type: 'pause' } });
		worker.postMessage({ run: 1, command: { type: 'resume' } });
		expect(fake.sent).toEqual([]);
		fake.open();
		worker.postMessage({ run: 1, command: { type: 'step', ticks: 1 } });
		expect(fake.sent.map((b) => (decodeWire(b) as { command: { type: string } }).command.type)).toEqual(['pause', 'resume', 'step']);
	});

	it('hands the bridge what a worker would, typed arrays included, and flags what it cannot read', () => {
		const { fake, got, unreadable } = setup();
		fake.open();
		fake.receive(encodeWire({ type: 'overlay', paths: new Float32Array([1, 2, 3, 4]), heat: null, horizonTicks: 3 }));
		fake.receive(new Uint8Array([9, 9, 9]));
		expect(got).toEqual([{ type: 'overlay', paths: new Float32Array([1, 2, 3, 4]), heat: null, horizonTicks: 3 }]);
		expect(unreadable()).toBe(1);
	});

	it('reports a sidecar it could not reach, or a connection that dropped, once', () => {
		const never = setup();
		never.fake.drop();
		expect(never.errors).toEqual(["can't reach the simulation sidecar at ws://127.0.0.1:8787; is it running (pnpm sidecar)?"]);
		const dropped = setup();
		dropped.fake.open();
		dropped.fake.drop();
		dropped.fake.drop();
		expect(dropped.errors).toEqual(['the connection to the simulation sidecar at ws://127.0.0.1:8787 closed']);
		// After that nothing more goes out.
		dropped.worker.postMessage({ run: 1, command: { type: 'pause' } });
		expect(dropped.fake.sent).toEqual([]);
	});

	it('closes quietly when the page lets it go', () => {
		const { worker, fake, errors } = setup();
		fake.open();
		worker.terminate();
		fake.drop();
		expect(fake.closed).toBe(true);
		expect(errors).toEqual([]);
	});
});

describe('simTarget', () => {
	it('takes a ws:// address on this machine', () => {
		expect(simTarget('')).toEqual({ url: null, problem: null });
		expect(simTarget('?preset=small')).toEqual({ url: null, problem: null });
		expect(simTarget('?sim=ws://127.0.0.1:8787')).toEqual({ url: 'ws://127.0.0.1:8787', problem: null });
		expect(simTarget('?sim=ws://localhost:9000/')).toEqual({ url: 'ws://localhost:9000', problem: null });
		expect(simTarget(`?sim=${encodeURIComponent('ws://[::1]:8787')}`)).toEqual({ url: 'ws://[::1]:8787', problem: null });
	});

	it('ignores anything else, and says why', () => {
		for (const sim of [
			'ws://evil.example:8787',
			'wss://127.0.0.1:8787',
			'http://127.0.0.1:8787',
			'ws://user:pw@127.0.0.1:1',
			'ws://127.0.0.1:1/x',
			'ws://10.0.0.1:1'
		])
			expect(simTarget(`?sim=${encodeURIComponent(sim)}`), sim).toEqual({
				url: null,
				problem: expect.stringMatching(/ws:\/\/ address on this machine/)
			});
		expect(simTarget('?sim=nope')).toEqual({ url: null, problem: 'Ignored sim=nope: not an address.' });
	});
});

describe('engine choice', () => {
	it('offers the sidecar in use, or one the desktop app started, if it is on this machine', () => {
		expect(availableSidecar('', undefined)).toBeNull();
		expect(availableSidecar('?sim=ws://127.0.0.1:1', undefined)).toBe('ws://127.0.0.1:1');
		expect(availableSidecar('', { sidecar: 'ws://127.0.0.1:2' })).toBe('ws://127.0.0.1:2');
		expect(availableSidecar('?sim=ws://127.0.0.1:1', { sidecar: 'ws://127.0.0.1:2' })).toBe('ws://127.0.0.1:1');
		expect(availableSidecar('', { sidecar: 'ws://evil.example:2' })).toBeNull();
		expect(availableSidecar('', { sidecar: 3 as unknown as string })).toBeNull();
		// A sidecar this tab used before, so the worker can switch back to it.
		expect(availableSidecar('', undefined, 'ws://127.0.0.1:3')).toBe('ws://127.0.0.1:3');
		expect(availableSidecar('', { sidecar: 'ws://127.0.0.1:2' }, 'ws://127.0.0.1:3')).toBe('ws://127.0.0.1:2');
		expect(availableSidecar('', undefined, 'ws://evil.example:3')).toBeNull();
	});

	it('switches the address between the sidecar and the worker, keeping the rest', () => {
		expect(engineSearch('?preset=small&seed=4', 'ws://127.0.0.1:9')).toBe('?preset=small&seed=4&sim=ws%3A%2F%2F127.0.0.1%3A9');
		expect(engineSearch('?preset=small&sim=ws%3A%2F%2F127.0.0.1%3A9', null)).toBe('?preset=small');
		expect(engineSearch('?sim=ws%3A%2F%2F127.0.0.1%3A9', null)).toBe('');
	});
});
