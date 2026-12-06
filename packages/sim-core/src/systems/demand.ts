/**
 * Placeholder demand, until M3's orders. Each tick it may create one "bring pod P to station S"
 * task, at an average of `podVisitsPerHour`, drawing from the 'demand' random stream. M3's order
 * system and warehouse manager replace it.
 *
 * At most one trip per tick (so the rate tops out at one per tick), and no new trips while the
 * backlog of unassigned ones is twice the fleet size.
 */
import { stream } from '../index';
import { insert } from '../store';
import { emit, type SystemContext, taskRef } from './context';

export function demand(ctx: SystemContext): void {
	const { state } = ctx;
	const { world, settings } = state;
	const p = Math.min(1, (settings.podVisitsPerHour * state.clock.tickMs) / 3_600_000);
	if (p <= 0) return;
	const rng = stream(state, 'demand');
	if (!rng.chance(p)) return;

	const tasks = Object.values(world.task.rows);
	const backlog = tasks.filter((t) => t.kind === 'fetchPod' && t.status === 'open').length;
	if (backlog >= 2 * settings.robots) return;
	const taken = new Set(tasks.map((t) => t.podId));
	const pods = Object.values(world.pod.rows).filter((pod) => !taken.has(pod.id));
	const stations = Object.values(world.station.rows).filter((s) => s.kind === 'pick');
	if (pods.length === 0 || stations.length === 0) return;
	const pod = rng.pick(pods);
	const station = rng.pick(stations);
	const task = insert(world.task, {
		kind: 'fetchPod',
		status: 'open',
		robotId: null,
		phase: 'toPod',
		podId: pod.id,
		stationId: station.id,
		chargerId: null,
		spot: null,
		createdTick: ctx.now
	});
	emit(ctx, 'TaskCreated', [taskRef(task), { kind: 'pod', id: pod.id }, { kind: 'station', id: station.id }], { kind: 'fetchPod' });
}
