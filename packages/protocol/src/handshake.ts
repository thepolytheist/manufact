/**
 * The greeting the page and a sidecar exchange before anything else, so a page and a sidecar from
 * different builds find out before a run starts, not after the sidecar has replaced one.
 *
 * The sidecar sends `hello` as soon as a page connects; the page answers with its own once the
 * versions match, and only then sends its commands. Either side refuses a peer whose versions differ,
 * or that sends something else first (a build from before the handshake).
 */
import { ENGINE_VERSION } from '@manufact/sim-core';

/**
 * The version of the messages between the page and the sim. Raise it whenever a message changes
 * shape, so a page and a sidecar that would misread each other refuse to talk. `ENGINE_VERSION`
 * covers the sim's own results.
 */
export const PROTOCOL_VERSION = 2;

/** How long either side waits for the other's greeting. A build from before the handshake never sends one. */
export const HELLO_TIMEOUT_MS = 5000;

export interface HelloMessage {
	type: 'hello';
	engineVersion: string;
	protocolVersion: number;
}

/** This build's greeting. */
export function hello(): HelloMessage {
	return { type: 'hello', engineVersion: ENGINE_VERSION, protocolVersion: PROTOCOL_VERSION };
}

export function isHello(value: unknown): value is HelloMessage {
	if (typeof value !== 'object' || value === null) return false;
	const v = value as Record<string, unknown>;
	return v.type === 'hello' && typeof v.engineVersion === 'string' && Number.isSafeInteger(v.protocolVersion);
}

/** The most of a peer's version string a message repeats: whatever it sent, a refusal stays short. */
const SHOWN = 40;
const shown = (version: string) => (version.length > SHOWN ? `${version.slice(0, SHOWN)}…` : version);

/**
 * Why this build can't talk to the peer that sent `message` first, or null if it can. `peer` names
 * the other side in the message, e.g. "the sidecar at ws://127.0.0.1:8787".
 */
export function helloProblem(message: unknown, peer: string): string | null {
	if (!isHello(message))
		return `${peer} didn't say which version it is: it is from an older build. Run the page and the sidecar from the same build.`;
	const mine = hello();
	if (message.engineVersion === mine.engineVersion && message.protocolVersion === mine.protocolVersion) return null;
	return `${peer} runs engine ${shown(message.engineVersion)} (protocol ${message.protocolVersion}); this is engine ${mine.engineVersion} (protocol ${mine.protocolVersion}). Run the page and the sidecar from the same build.`;
}
