/**
 * The simulation's host-side loop, shared by the page's Web Worker and the sidecar: `Runner` owns
 * the sim, paces it, records it for seek and replay, and posts the messages the page draws from.
 * A host gives it `post` and `now` (and a snapshot codec), and feeds it what the page sends.
 */
export { congestionWorld, PLANNING_HEADER, type PlanTiming, planningCsv, timedPlanner } from './congestion';
export { formatClock } from './format';
export {
	type Checkpoint,
	type Codec,
	gzipCodec,
	plainCodec,
	RECORDER_DEFAULTS,
	Recorder,
	type RecorderOptions,
	type SnapshotInfo
} from './recorder';
export {
	CADENCE,
	FULL_DIFF_ORDERS,
	HEAT_HORIZON_TICKS,
	MAX_GAP_MS,
	RETAIN_EVENTS,
	Runner,
	type RunnerHost,
	type RunnerOptions,
	STEP_BUDGET_MS
} from './runner';
