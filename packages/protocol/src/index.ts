/**
 * Messages between the UI thread and the simulation worker. M4 fills this out with pose
 * frames and entity diffs; for now it defines the command envelope both sides agree on.
 */
import { isSimCommand, type SimCommand } from '@manufact/sim-core';

export type { SimCommand } from '@manufact/sim-core';

/**
 * Runner controls: handled by the worker's loop, not recorded in the sim's command log.
 * (Pausing and speed are sim commands, so replays reproduce them.)
 */
export type RunnerCommand = { type: 'step'; ticks: number };

/** UI → worker commands. Sim commands are applied by the sim at the next tick boundary. */
export type Command = SimCommand | RunnerCommand;

export type CommandType = Command['type'];

/** Narrow an unknown message (for example from `postMessage`) to a well-formed Command. */
export function isCommand(value: unknown): value is Command {
	if (typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'step') {
		const ticks = (value as { ticks?: unknown }).ticks;
		return Number.isInteger(ticks) && (ticks as number) >= 0;
	}
	return isSimCommand(value);
}
