import { describe, expect, it } from 'vitest';
import {
	encodeRobots,
	isCommand,
	isEntityRef,
	isEnvelope,
	isScenario,
	isWorkerMessage,
	presetScenario,
	ROBOT_STATES,
	ROBOT_STRIDE,
	type RobotFrame,
	readRobot,
	robotCount,
	type Scenario,
	stateCode
} from './index';

const SCENARIO: Scenario = { ...presetScenario('small'), settings: { robots: 12 } };

describe('isEnvelope', () => {
	it('takes a well-formed command stamped with a run number, and nothing else', () => {
		expect(isEnvelope({ run: 0, command: { type: 'pause' } })).toBe(true);
		expect(isEnvelope({ run: 3, command: { type: 'load', scenario: SCENARIO } })).toBe(true);
		expect(isEnvelope({ type: 'pause' })).toBe(false);
		expect(isEnvelope({ run: -1, command: { type: 'pause' } })).toBe(false);
		expect(isEnvelope({ run: 1.5, command: { type: 'pause' } })).toBe(false);
		expect(isEnvelope({ run: '1', command: { type: 'pause' } })).toBe(false);
		expect(isEnvelope({ run: 1, command: { type: 'explode' } })).toBe(false);
		expect(isEnvelope(null)).toBe(false);
	});
});

describe('isCommand', () => {
	it('accepts well-formed commands', () => {
		expect(isCommand({ type: 'pause' })).toBe(true);
		expect(isCommand({ type: 'step', ticks: 5 })).toBe(true);
		expect(isCommand({ type: 'setSpeed', speed: 2 })).toBe(true);
		expect(isCommand({ type: 'injectFault', fault: 'stationDown', target: { kind: 'station', id: 1 } })).toBe(true);
		expect(isCommand({ type: 'load', scenario: SCENARIO })).toBe(true);
		expect(isCommand({ type: 'select', ref: { kind: 'robot', id: 3 } })).toBe(true);
		expect(isCommand({ type: 'select', ref: null })).toBe(true);
		expect(isCommand({ type: 'overlays', paths: true, heat: false })).toBe(true);
		expect(isCommand({ type: 'export', what: 'metrics' })).toBe(true);
		expect(isCommand({ type: 'export', what: 'robots' })).toBe(false);
		expect(isCommand({ type: 'seek', tick: 1200 })).toBe(true);
		expect(isCommand({ type: 'seek', tick: -1 })).toBe(false);
		expect(isCommand({ type: 'seek', tick: 1.5 })).toBe(false);
	});

	it('rejects malformed messages', () => {
		expect(isCommand(null)).toBe(false);
		expect(isCommand('pause')).toBe(false);
		expect(isCommand([])).toBe(false);
		expect(isCommand({ type: 'explode' })).toBe(false);
		expect(isCommand({ type: 'step', ticks: -1 })).toBe(false);
		expect(isCommand({ type: 'step', ticks: 1.5 })).toBe(false);
		expect(isCommand({ type: 'step', ticks: 2 ** 53 })).toBe(false);
		expect(isCommand({ type: 'setSpeed', multiplier: 2 })).toBe(false);
		expect(isCommand({ type: 'setSpeed', speed: 0 })).toBe(false);
		expect(isCommand({ type: 'setSpeed', speed: Number.NaN })).toBe(false);
		expect(isCommand({ type: 'load', scenario: { ...SCENARIO, floor: { ...SCENARIO.floor, preset: 'huge' } } })).toBe(false);
		expect(isCommand({ type: 'load' })).toBe(false);
		expect(isCommand({ type: 'select', ref: { kind: 'robot' } })).toBe(false);
		expect(isCommand({ type: 'select', ref: { kind: 'dragon', id: 1 } })).toBe(false);
		expect(isCommand({ type: 'select' })).toBe(false);
		expect(isCommand({ type: 'overlays', paths: 1, heat: false })).toBe(false);
	});
});

describe('isScenario', () => {
	it('checks every field', () => {
		expect(isScenario(SCENARIO)).toBe(true);
		expect(isScenario({ ...SCENARIO, seed: 1.5 })).toBe(false);
		expect(isScenario({ ...SCENARIO, settings: null })).toBe(false);
		expect(isScenario({ ...SCENARIO, speed: 0 })).toBe(false);
		expect(isScenario({ ...SCENARIO, speed: 1e6 })).toBe(false);
	});

	it('checks entity refs', () => {
		expect(isEntityRef({ kind: 'order', id: 1 })).toBe(true);
		expect(isEntityRef({ kind: 'order', id: '1' })).toBe(false);
	});
});

describe('frames', () => {
	const robots: RobotFrame[] = [
		{ id: 1, x: 2.5, z: 7, heading: 1.5, lift: 0.25, state: 'moving', battery: 0.5, pod: 12 },
		{ id: 2, x: 0, z: 0, heading: 0, lift: 0, state: 'faulted', battery: 0, pod: null }
	];

	it('round-trips robots through the buffer', () => {
		const buf = encodeRobots(robots);
		expect(buf.length).toBe(2 * ROBOT_STRIDE);
		expect(robotCount(buf)).toBe(2);
		expect([readRobot(buf, 0), readRobot(buf, 1)]).toEqual(robots);
	});

	it('codes every robot state', () => {
		for (const state of ROBOT_STATES) expect(ROBOT_STATES[stateCode(state)]).toBe(state);
	});
});

describe('isWorkerMessage', () => {
	it('accepts each message type', () => {
		const metrics = {};
		const messages = [
			{ type: 'ready', engineVersion: '0', scenario: SCENARIO, tickMs: 100, world: { facility: 'toteG2P' } },
			{
				type: 'frame',
				tick: 1,
				paused: false,
				speed: 1,
				actualSpeed: 1,
				head: 1,
				replaying: false,
				seekTarget: null,
				robots: new Float32Array(ROBOT_STRIDE)
			},
			{
				type: 'diff',
				facility: 'toteG2P',
				tick: 1,
				orders: [],
				orderCounts: {},
				samples: [],
				stations: [],
				metrics,
				faults: [],
				technicians: [],
				droppedPods: []
			},
			{ type: 'scenario', scenario: SCENARIO },
			{ type: 'export', what: 'orders', text: 'id\r\n' },
			{ type: 'inspect', ref: { kind: 'robot', id: 1 }, view: null, timeline: [] },
			{ type: 'overlay', paths: null, heat: new Uint16Array(4), horizonTicks: 300 },
			{ type: 'error', message: 'boom' }
		];
		for (const m of messages) expect(isWorkerMessage(m), m.type).toBe(true);
	});

	it('rejects malformed ones', () => {
		expect(isWorkerMessage({ type: 'nope' })).toBe(false);
		expect(isWorkerMessage({ type: 'frame', tick: 1, robots: new Float32Array(3) })).toBe(false);
		expect(isWorkerMessage({ type: 'frame', tick: 1, robots: [1, 2] })).toBe(false);
		const frame = {
			type: 'frame',
			tick: 1,
			paused: false,
			speed: 1,
			actualSpeed: 1,
			head: 1,
			replaying: false,
			seekTarget: null,
			robots: new Float32Array(ROBOT_STRIDE)
		};
		expect(isWorkerMessage({ ...frame, paused: undefined })).toBe(false);
		expect(isWorkerMessage({ ...frame, speed: '1' })).toBe(false);
		expect(isWorkerMessage({ ...frame, actualSpeed: undefined })).toBe(false);
		expect(isWorkerMessage({ ...frame, head: 1.5 })).toBe(false);
		expect(isWorkerMessage({ ...frame, replaying: 'no' })).toBe(false);
		expect(isWorkerMessage({ ...frame, seekTarget: 40 })).toBe(true);
		expect(isWorkerMessage({ ...frame, seekTarget: -0.5 })).toBe(false);
		expect(isWorkerMessage({ type: 'overlay', paths: [], heat: null })).toBe(false);
		expect(isWorkerMessage({ type: 'error' })).toBe(false);
		expect(isWorkerMessage({ type: 'error', message: 'x', fatal: 'yes' })).toBe(false);
		expect(isWorkerMessage({ type: 'error', message: 'x', fatal: true })).toBe(true);
		expect(isWorkerMessage({ type: 'notice', message: 'branched' })).toBe(true);
		expect(isWorkerMessage({ type: 'notice' })).toBe(false);
		expect(isWorkerMessage({ type: 'inspect', ref: null, timeline: [] })).toBe(false);
		// A diff from before faults existed is missing its fault lists.
		expect(isWorkerMessage({ type: 'diff', tick: 1, orders: [], stations: [], metrics: {} })).toBe(false);
		expect(isWorkerMessage({ type: 'export', what: 'everything', text: '' })).toBe(false);
		expect(isWorkerMessage({ type: 'scenario', scenario: { ...SCENARIO, seed: 0.5 } })).toBe(false);
		expect(
			isWorkerMessage({ type: 'diff', tick: 1, orders: [], stations: [], metrics: {}, faults: [], technicians: {}, droppedPods: [] })
		).toBe(false);
		// A diff names its facility, which says what rows it has; a ready's world names the scenario's.
		const diff = { type: 'diff', tick: 1, samples: [], metrics: {}, faults: [], technicians: [] };
		const tote = { orders: [], orderCounts: {}, stations: [], droppedPods: [] };
		expect(isWorkerMessage({ ...diff, ...tote, facility: 'toteG2P' })).toBe(true);
		expect(isWorkerMessage({ ...diff, ...tote })).toBe(false);
		expect(isWorkerMessage({ ...diff, ...tote, facility: 'moonBase' })).toBe(false);
		expect(isWorkerMessage({ ...diff, facility: 'toteG2P', orders: [] })).toBe(false);
		const ready = { type: 'ready', engineVersion: '0', scenario: SCENARIO, tickMs: 100 };
		expect(isWorkerMessage({ ...ready, world: {} })).toBe(false);
		expect(isWorkerMessage({ ...ready, world: { facility: 'moonBase' } })).toBe(false);
	});
});
