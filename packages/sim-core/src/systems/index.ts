/**
 * The systems, in the order they run each tick. Each turns the state at tick `now` into the
 * state at `now + 1`; later systems see what earlier ones did.
 */
import type { SimEvent } from '../events';
import { faults } from '../faults';
import { recordMetrics } from '../metrics';
import { progress } from '../tasks/progress';
import { allocate } from './allocate';
import { chargeEnergy, chargingPolicy } from './charging';
import type { SystemContext } from './context';
import { resolveDeadlocks } from './deadlock';
import { move } from './motion';
import { generateOrders } from './orders';
import { packAndShip } from './packing';
import { planPaths } from './planning';
import { restock } from './restock';
import { pickAtStations } from './stations';
import { wms } from './wms';

export type { SystemContext } from './context';

export function runSystems(ctx: SystemContext): void {
	// Collect the tick's events as they happen: the log may forget some before the tick ends (with
	// `retainEvents`), and the metrics, which are hashed, must not depend on how many it keeps.
	const tickEvents: SimEvent[] = [];
	const unsubscribe = ctx.events.subscribe((event) => {
		tickEvents.push(event);
	});
	try {
		runAll(ctx);
	} finally {
		unsubscribe();
	}
	recordMetrics(ctx, tickEvents);
}

function runAll(ctx: SystemContext): void {
	generateOrders(ctx);
	faults(ctx);
	wms(ctx);
	chargingPolicy(ctx);
	allocate(ctx);
	progress(ctx);
	pickAtStations(ctx);
	planPaths(ctx);
	resolveDeadlocks(ctx);
	move(ctx);
	chargeEnergy(ctx);
	packAndShip(ctx);
	restock(ctx);
}
