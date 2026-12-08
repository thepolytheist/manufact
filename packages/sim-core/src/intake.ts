/**
 * The CommandIntake system: applies a command to the state at a tick boundary and records it.
 */
import { assertSpeed } from './clock';
import { type CommandRecord, isSimCommand, type SimCommand } from './commands';
import type { EventLog } from './events';
import { facilityOf } from './facilities';
import { addFault, faultProblem } from './faults';
import type { SimState } from './index';
import { cloneJson } from './json';
import { kinematicsFrom } from './robots/kinematics';
import { validateSettings } from './settings';
import { get, rows } from './store';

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
			// Each facility has its own settings: a key the run's facility doesn't use is refused, so it never enters the state.
			const facility = facilityOf(state);
			for (const key of Object.keys(command.settings))
				if (!(facility.settingKeys as readonly string[]).includes(key))
					throw new RangeError(`${key} is not a setting for ${facility.name}`);
			// Check the merged result first (e.g. chargeTarget above chargeThreshold), so a bad change records nothing.
			const next = { ...state.settings, ...cloneJson(command.settings) };
			validateSettings(next, state.layout ? clock.tickMs : undefined);
			Object.assign(state.settings, next);
			const kin = kinematicsFrom(state.settings);
			for (const robot of rows(world.robot)) robot.kin = { ...kin };
			facility.onSettings?.(state, command.settings);
			break;
		}
		case 'injectFault': {
			// Checked now, so a fault that can't happen is refused and never recorded. The faults
			// system checks again when it takes effect, in case its target changed meanwhile.
			const host = facilityOf(state);
			if (host.faults === false) throw new RangeError(`can't inject ${command.fault}: ${host.name} has no faults`);
			const at = command.atTick ?? clock.tick;
			if (at < clock.tick) throw new RangeError(`can't schedule a fault in the past: tick ${at} is before ${clock.tick}`);
			const problem = faultProblem(state, command.fault, command.target);
			if (problem) throw new RangeError(`can't inject ${command.fault}: ${problem}`);
			addFault(state, command.fault, command.target, at, at > clock.tick ? 'scheduled' : 'manual');
			break;
		}
		case 'resolveFault': {
			const host = facilityOf(state);
			if (host.faults === false) throw new RangeError(`no fault ${command.faultId} to resolve: ${host.name} has no faults`);
			const fault = get(world.fault, command.faultId);
			if (!fault || fault.phase === 'resolved') throw new RangeError(`no fault ${command.faultId} to resolve`);
			// The faults system resolves it this tick, as if its repair had just finished.
			fault.repairDue = clock.tick;
			break;
		}
	}
	const record: CommandRecord = { tick: clock.tick, seq: state.commands.length, command: cloneJson(command) };
	state.commands.push(record);
	events.emit(clock.tick, 'CommandApplied', [], { command: record.command });
	for (const emit of effects) emit();
	return record;
}
