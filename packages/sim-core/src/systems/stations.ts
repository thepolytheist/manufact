/**
 * Pick stations. A pod that has arrived at its station stays while the station's picker works
 * through the trip's picks one at a time, including picks the WMS adds meanwhile; then it is
 * sent home.
 *
 * - A human takes about `humanPickMs` per pick. With chance `humanErrorRate` the tote gets one
 *   unit too many or too few.
 * - A robotic arm takes `armCycleMs` per grasp attempt. An attempt fails with chance
 *   `graspFailRate` and is retried up to `maxGraspRetries` times; after that the pick is given
 *   up and its units never reach the tote.
 *
 * Either way the system records the booked units as picked; pack verification catches the
 * difference (and M5's recovery deals with it). Draws come from the 'picking' stream.
 */
import { stream } from '../index';
import type { Robot, Station, Task } from '../model';
import { applyPick, orderRef, setStatus } from '../orders/lifecycle';
import { serviceMs } from '../orders/sample';
import { ticksFor } from '../robots/kinematics';
import { must, rows } from '../store';
import { emit, type SystemContext, taskOf } from './context';

export function pickAtStations(ctx: SystemContext): void {
	for (const robot of rows(ctx.state.world.robot)) {
		if (robot.state === 'faulted') continue;
		const task = taskOf(ctx, robot);
		if (task?.kind !== 'fetchPod' || task.phase !== 'atStation') continue;
		const station = must(ctx.state.world.station, task.stationId as number);
		// A station that is down picks nothing; the pod waits for the repair.
		if (station.faultId !== null) continue;
		work(ctx, robot, task, station);
	}
}

function work(ctx: SystemContext, robot: Robot, task: Task, station: Station): void {
	const { settings, clock } = ctx.state;
	const rng = stream(ctx.state, 'picking');
	const startNext = () => {
		const mean = station.picker === 'arm' ? settings.armCycleMs : settings.humanPickMs;
		task.pickDue = ctx.now + Math.max(1, ticksFor(serviceMs(rng, mean, settings.serviceSpread), clock.tickMs));
	};
	for (;;) {
		const pick = task.picks.find((p) => !p.done);
		if (!pick) {
			task.phase = 'toHome';
			robot.state = 'idle';
			return;
		}
		if (task.pickDue === null) {
			startNext();
			// Service has begun for this pick's order: it is now being picked.
			const order = must(ctx.state.world.order, pick.orderId);
			if (order.status === 'allocated') setStatus(ctx, order, 'picking', [{ kind: 'station', id: station.id }]);
		}
		if (ctx.now < (task.pickDue as number)) return;
		task.pickDue = null;

		let taken = pick.qty;
		if (station.picker === 'arm') {
			if (rng.chance(settings.graspFailRate)) {
				task.graspFails++;
				const order = must(ctx.state.world.order, pick.orderId);
				emit(ctx, 'GraspFailed', [{ kind: 'station', id: station.id }, orderRef(order), { kind: 'pod', id: task.podId as number }], {
					attempt: task.graspFails
				});
				if (task.graspFails <= settings.maxGraspRetries) continue;
				taken = 0;
			}
		} else {
			const miscount = rng.chance(settings.humanErrorRate);
			const up = rng.chance(0.5);
			if (miscount) taken = Math.max(0, pick.qty + (up ? 1 : -1));
		}
		task.graspFails = 0;
		applyPick(ctx, task, pick, taken);
	}
}
