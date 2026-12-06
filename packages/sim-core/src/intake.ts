/**
 * The CommandIntake system: applies a command to the state at a tick boundary and records it.
 */
import { assertSpeed } from './clock';
import { type CommandRecord, isSimCommand, type SimCommand } from './commands';
import type { EventLog } from './events';
import type { SimState } from './index';
import { cloneJson } from './json';
import { kinematicsFrom } from './robots/kinematics';
import { validateSettings } from './settings';
import { insert, rows } from './store';

/** Throws a RangeError if `command` is malformed, so bad input never reaches the log. */
export function assertCommand(command: unknown): asserts command is SimCommand {
	if (!isSimCommand(command)) throw new RangeError(`not a valid command: ${JSON.stringify(command)}`);
}

/**
 * Applies `command` in three phases: change the state (a command that throws here is never
 * recorded), record it, then emit `CommandApplied` and the events it caused. So any subscriber,
 * even one reacting to a command's effects, sees a command log that reproduces the state.
 */
export function applyCommand(state: SimState, events: EventLog, command: SimCommand): CommandRecord {
	const { clock, world } = state;
	const effects: (() => void)[] = [];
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
			// Check the merged result first (e.g. chargeTarget above chargeThreshold), so a bad change records nothing.
			const next = { ...state.settings, ...cloneJson(command.settings) };
			validateSettings(next, state.layout ? clock.tickMs : undefined);
			Object.assign(state.settings, next);
			const kin = kinematicsFrom(state.settings);
			for (const robot of rows(world.robot)) robot.kin = { ...kin };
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
			effects.push(() => events.emit(clock.tick, 'FaultInjected', refs, { fault: command.fault }));
			break;
		}
	}
	const record: CommandRecord = { tick: clock.tick, seq: state.commands.length, command: cloneJson(command) };
	state.commands.push(record);
	events.emit(clock.tick, 'CommandApplied', [], { command: record.command });
	for (const emit of effects) emit();
	return record;
}
