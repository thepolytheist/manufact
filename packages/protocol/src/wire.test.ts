import { describe, expect, it } from 'vitest';
import { encodeRobots, type FrameMessage, isWorkerMessage, type OverlayMessage, ROBOT_STRIDE } from './index';
import { decodeWire, encodeWire } from './wire';

const roundTrip = (v: unknown) => decodeWire(encodeWire(v));

describe('wire format', () => {
	it('carries a frame with its pose buffer, and the result passes the guard', () => {
		const frame: FrameMessage = {
			type: 'frame',
			tick: 12.5,
			paused: false,
			speed: 2,
			actualSpeed: 1.9,
			head: 40,
			replaying: false,
			seekTarget: null,
			robots: encodeRobots([
				{ id: 1, x: 1.5, z: 2.25, heading: 0.5, lift: 0, state: 'moving', battery: 0.75, pod: null },
				{ id: 2, x: 3, z: 4, heading: 1, lift: 1, state: 'idle', battery: 1, pod: 7 }
			])
		};
		const back = roundTrip(frame) as FrameMessage;
		expect(back).toEqual(frame);
		expect(back.robots).toBeInstanceOf(Float32Array);
		expect(back.robots.length).toBe(2 * ROBOT_STRIDE);
		expect(isWorkerMessage(back)).toBe(true);
	});

	it('carries an overlay with both arrays, or with nulls', () => {
		const heat = new Uint16Array([0, 3, 65535, 1, 2]);
		const on: OverlayMessage = { type: 'overlay', paths: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]), heat, horizonTicks: 300 };
		const back = roundTrip(on) as OverlayMessage;
		expect(back).toEqual(on);
		expect(back.heat).toBeInstanceOf(Uint16Array);
		expect(isWorkerMessage(back)).toBe(true);
		const off: OverlayMessage = { type: 'overlay', paths: null, heat: null, horizonTicks: 300 };
		expect(roundTrip(off)).toEqual(off);
	});

	it('keeps typed arrays that are views into a larger buffer, and numbers JSON has no form for', () => {
		const big = new Float32Array([9, 8, 7, 6, 5]);
		const value = {
			a: big.subarray(1, 4),
			b: [new Uint8Array([1, 2, 3]), new Int32Array([-1])],
			n: [Number.NaN, Infinity, -Infinity, 0, -1.5]
		};
		const back = roundTrip(value) as typeof value;
		expect(Array.from(back.a)).toEqual([8, 7, 6]);
		expect(back.b[0]).toEqual(new Uint8Array([1, 2, 3]));
		expect(back.b[1]).toEqual(new Int32Array([-1]));
		expect(back.n).toEqual([Number.NaN, Infinity, -Infinity, 0, -1.5]);
	});

	it('carries plain JSON (a large command envelope) unchanged', () => {
		const envelope = {
			run: 3,
			command: { type: 'loadReplay', replay: { commands: Array.from({ length: 5000 }, (_, i) => ({ tick: i, seq: i })) } }
		};
		expect(roundTrip(envelope)).toEqual(envelope);
	});

	it('refuses what it would not read back the same', () => {
		expect(() => encodeWire({ $typed: 'f32' })).toThrow(/own "\$typed"/);
		expect(() => encodeWire(new BigInt64Array(1))).toThrow(/BigInt64Array/);
		expect(() => encodeWire(undefined)).toThrow(/nothing to send/);
	});

	it('refuses malformed input with a reason', () => {
		const good = encodeWire({ type: 'overlay', paths: new Float32Array([1, 2, 3, 4]), heat: null, horizonTicks: 1 });
		expect(() => decodeWire(new Uint8Array([1, 2, 3]))).toThrow(/not a wire message/);
		expect(() => decodeWire(good.subarray(0, 12))).toThrow(/cut short/);
		expect(() => decodeWire(good.subarray(0, good.length - 4))).toThrow(/past the end/);
		const slot = (json: string) => {
			const text = Uint8Array.from(json, (c) => c.charCodeAt(0)); // ASCII
			const out = new Uint8Array(8 + text.length);
			out.set([0x4d, 0x46, 0x57, 0x31]);
			new DataView(out.buffer).setUint32(4, text.length, true);
			out.set(text, 8);
			return out;
		};
		expect(() => decodeWire(slot('{"$typed":"f16","o":0,"n":0}'))).toThrow(/unknown typed array kind/);
		expect(() => decodeWire(slot('{"$typed":"f32","o":3,"n":0}'))).toThrow(/bad typed array slot/);
		expect(() => decodeWire(slot('{"$num":"1e400"}'))).toThrow(/bad number slot/);
		expect(decodeWire(slot('{"$typed":"u8","o":0,"n":0}'))).toEqual(new Uint8Array(0));
	});

	it('refuses slots that share bytes, so a small message cannot decode into many copies', () => {
		const message = (json: string, section: number) => {
			const text = Uint8Array.from(json, (c) => c.charCodeAt(0)); // ASCII
			const start = Math.ceil((8 + text.length) / 8) * 8;
			const out = new Uint8Array(start + section);
			out.set([0x4d, 0x46, 0x57, 0x31]);
			new DataView(out.buffer).setUint32(4, text.length, true);
			out.set(text, 8);
			return out;
		};
		const one = '{"$typed":"u8","o":0,"n":8}';
		expect(decodeWire(message(`[${one}]`, 8))).toEqual([new Uint8Array(8)]);
		expect(() => decodeWire(message(`[${one},${one}]`, 8))).toThrow(/add up to more than the message holds/);
	});
});
