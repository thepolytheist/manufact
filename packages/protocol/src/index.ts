/**
 * Messages between the UI thread and the simulation worker. M4 fills this out with pose
 * frames and entity diffs; for now it defines the command envelope both sides agree on.
 */

/** UI → worker commands. Applied by the sim at the next tick boundary. */
export type Command = { type: 'pause' } | { type: 'resume' } | { type: 'step'; ticks: number } | { type: 'setSpeed'; multiplier: number };

export type CommandType = Command['type'];

const COMMAND_TYPES: ReadonlySet<string> = new Set<CommandType>(['pause', 'resume', 'step', 'setSpeed']);

/** Narrow an unknown message (for example from `postMessage`) to a well-formed Command. */
export function isCommand(value: unknown): value is Command {
	if (typeof value !== 'object' || value === null) return false;
	const msg = value as Record<string, unknown>;
	if (typeof msg.type !== 'string' || !COMMAND_TYPES.has(msg.type)) return false;
	switch (msg.type) {
		case 'step':
			return Number.isInteger(msg.ticks) && (msg.ticks as number) >= 0;
		case 'setSpeed':
			return typeof msg.multiplier === 'number' && Number.isFinite(msg.multiplier) && msg.multiplier > 0;
		default:
			return true;
	}
}
