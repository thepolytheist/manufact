/**
 * The wire format for messages that cross a socket instead of `postMessage`: the sidecar and the
 * page use it both ways. A Worker's structured clone keeps typed arrays and numbers like `NaN`
 * as they are; JSON doesn't, so this adds them back.
 *
 * Layout: 4 bytes of magic (`MFW1`), a little-endian uint32 with the JSON's byte length, the JSON
 * as UTF-8, zero padding to a multiple of 8, then the bytes of each typed array, each starting
 * at a multiple of 8. In the JSON a typed array is `{"$typed": kind, "o": offset, "n": length}`
 * (offset from the start of the array section) and a number JSON can't hold is `{"$num": "NaN"}`.
 * Decoding rebuilds exactly what was encoded, so the receiving side checks messages with the same
 * guards (`isWorkerMessage`, `isEnvelope`) as a Worker's.
 */

// Every host this runs on (browsers, Workers, Node, Bun) has these; the package's types stay DOM-free.
declare const TextEncoder: new () => { encode(text: string): Uint8Array };
declare const TextDecoder: new (label: string, options: { fatal: boolean }) => { decode(bytes: Uint8Array): string };

const MAGIC = [0x4d, 0x46, 0x57, 0x31]; // "MFW1"
const HEADER = 8;

const KINDS = {
	f32: Float32Array,
	f64: Float64Array,
	u8: Uint8Array,
	u16: Uint16Array,
	u32: Uint32Array,
	i32: Int32Array
} as const;
type Kind = keyof typeof KINDS;
type Typed = InstanceType<(typeof KINDS)[Kind]>;

const kindOf = (v: ArrayBufferView): Kind | null => {
	for (const k of Object.keys(KINDS) as Kind[]) if (v instanceof KINDS[k]) return k;
	return null;
};

const align8 = (n: number) => (n + 7) & ~7;

/** Encodes a message (any JSON-like value, typed arrays included) for a socket. */
export function encodeWire(value: unknown): Uint8Array {
	const arrays: Typed[] = [];
	let offset = 0;
	const json = JSON.stringify(value, function (this: unknown, _key, v: unknown) {
		if (typeof v === 'number' && !Number.isFinite(v)) return { $num: String(v) };
		if (ArrayBuffer.isView(v)) {
			const kind = kindOf(v);
			if (!kind) throw new TypeError(`can't send a ${v.constructor.name} over the wire`);
			const slot = { $typed: kind, o: offset, n: (v as Typed).length };
			arrays.push(v as Typed);
			offset = align8(offset + v.byteLength);
			return slot;
		}
		if (v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.hasOwn(v, '$typed') || Object.hasOwn(v, '$num')))
			throw new TypeError('a message may not have its own "$typed" or "$num" field');
		return v;
	});
	if (json === undefined) throw new TypeError('nothing to send');
	const text = new TextEncoder().encode(json);
	const start = align8(HEADER + text.length);
	const out = new Uint8Array(start + offset);
	out.set(MAGIC, 0);
	new DataView(out.buffer).setUint32(4, text.length, true);
	out.set(text, HEADER);
	let at = start;
	for (const a of arrays) {
		out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
		at = align8(at + a.byteLength);
	}
	return out;
}

/** Decodes what `encodeWire` made. Anything else throws a `TypeError` saying what is wrong. */
export function decodeWire(bytes: Uint8Array): unknown {
	if (bytes.length < HEADER || MAGIC.some((b, i) => bytes[i] !== b)) throw new TypeError('not a wire message');
	const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
	if (HEADER + length > bytes.length) throw new TypeError('wire message cut short');
	const start = align8(HEADER + length);
	const section = Math.max(0, bytes.length - start);
	const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(HEADER, HEADER + length));
	// The encoder gives every array its own bytes, so all of them together fit in the section. Slots
	// that share bytes could otherwise make a small message decode into gigabytes of copies.
	let decoded = 0;
	return JSON.parse(text, (_key, v: unknown) => {
		if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
		if (Object.hasOwn(v, '$num')) {
			const { $num } = v as { $num: unknown };
			if ($num === 'NaN' || $num === 'Infinity' || $num === '-Infinity') return Number($num);
			throw new TypeError(`bad number slot: ${String($num)}`);
		}
		if (!Object.hasOwn(v, '$typed')) return v;
		const { $typed, o, n } = v as { $typed: unknown; o: unknown; n: unknown };
		if (typeof $typed !== 'string' || !Object.hasOwn(KINDS, $typed)) throw new TypeError(`unknown typed array kind: ${String($typed)}`);
		const Ctor = KINDS[$typed as Kind];
		const size = Ctor.BYTES_PER_ELEMENT;
		if (!Number.isSafeInteger(o) || !Number.isSafeInteger(n) || (o as number) < 0 || (n as number) < 0 || (o as number) % 8 !== 0)
			throw new TypeError('bad typed array slot');
		if ((o as number) + (n as number) * size > section) throw new TypeError('typed array runs past the end of the message');
		decoded += (n as number) * size;
		if (decoded > section) throw new TypeError('typed arrays add up to more than the message holds');
		const from = bytes.byteOffset + start + (o as number);
		// A copy: the socket's buffer may be reused, and the copy is aligned for any element size.
		return new Ctor(bytes.buffer.slice(from, from + (n as number) * size) as ArrayBuffer);
	});
}
