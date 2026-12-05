/**
 * The CommandIntake system: applies a command to the state at a tick boundary and records it.
 */
import { assertSpeed } from './clock';
import { type CommandRecord, isSimCommand, type SimCommand } from './commands';
import type { EventLog } from './events';
import type { SimState } from './index';
import { insert, rows } from './store';

/** Throws a RangeError if `command` is malformed, so bad input never reaches the log. */
export function assertCommand(command: unknown): asserts command is SimCommand {
	if (!isSimCommand(command)) throw new RangeError(`not a valid command: ${JSON.stringify(command)}`);
}

export function applyCommand(state: SimState, events: EventLog, command: SimCommand): CommandRecord {
	const { clock, world } = state;
	switch (command.type) {
		case 'pause':
			clock.paused = true;
			break;
		case 'resume':
			clock.paused = false;
			break;
		case 'setSpeed':
			assertSpeed(command.speed);
			clock.speed = command.speed;
			break;
		case 'updateSettings': {
			Object.assign(state.settings, command.settings);
			const { picker, pickers } = state.settings;
			rows(world.station)
				.filter((s) => s.kind === 'pick')
				.forEach((s, i) => {
					s.picker = pickers[i] ?? picker;
				});
			break;
		}
		case 'injectFault': {
			const fault = insert(world.fault, { type: command.fault, target: command.target, startTick: clock.tick, clearedTick: null });
			const refs = [{ kind: 'fault' as const, id: fault.id }, ...(command.target ? [command.target] : [])];
			events.emit(clock.tick, 'FaultInjected', refs, { fault: command.fault });
			break;
		}
	}
	const record: CommandRecord = { tick: clock.tick, seq: state.commands.length, command: structuredCloneJson(command) };
	state.commands.push(record);
	events.emit(clock.tick, 'CommandApplied', [], { command: record.command });
	return record;
}

/** A deep copy through JSON, so later changes to the caller's object can't rewrite history. */
function structuredCloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}
