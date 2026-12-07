import { ENGINE_VERSION } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { hello, helloProblem, isHello, PROTOCOL_VERSION } from './handshake';
import { decodeWire, encodeWire } from './wire';

describe('handshake', () => {
	it("greets with this build's versions, and survives the wire", () => {
		expect(hello()).toEqual({ type: 'hello', engineVersion: ENGINE_VERSION, protocolVersion: PROTOCOL_VERSION });
		expect(isHello(decodeWire(encodeWire(hello())))).toBe(true);
	});

	it('accepts a peer from the same build', () => {
		expect(helloProblem(hello(), 'the sidecar')).toBeNull();
	});

	it('refuses a peer whose engine or protocol differs, naming both', () => {
		expect(helloProblem({ ...hello(), engineVersion: '0.0.1' }, 'the sidecar at ws://127.0.0.1:8787')).toMatch(
			new RegExp(`^the sidecar at ws://127.0.0.1:8787 runs engine 0.0.1 .*this is engine ${ENGINE_VERSION.replaceAll('.', '\\.')}`)
		);
		expect(helloProblem({ ...hello(), protocolVersion: PROTOCOL_VERSION + 1 }, 'the page')).toMatch(/protocol/);
	});

	it("repeats at most a short part of a peer's version, however long it is", () => {
		const problem = helloProblem({ ...hello(), engineVersion: 'x'.repeat(1_000_000) }, 'the page') as string;
		expect(problem).toContain(`engine ${'x'.repeat(40)}… (protocol`);
		expect(problem.length).toBeLessThan(300);
	});

	it('refuses a peer that sends anything else first, as a build from before the handshake would', () => {
		for (const first of [{ type: 'ready' }, { run: 1, command: { type: 'pause' } }, null, 'hello', { type: 'hello', engineVersion: 1 }])
			expect(helloProblem(first, 'the page')).toMatch(/older build/);
	});
});
