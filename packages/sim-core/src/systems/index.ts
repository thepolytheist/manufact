/**
 * The systems, in the order they run each tick. Each turns the state at tick `now` into the
 * state at `now + 1`; later systems see what earlier ones did.
 */
import { progress } from '../tasks/progress';
import { allocate } from './allocate';
import { chargeEnergy, chargingPolicy } from './charging';
import type { SystemContext } from './context';
import { resolveDeadlocks } from './deadlock';
import { demand } from './demand';
import { move } from './motion';
import { generateOrders } from './orders';
import { planPaths } from './planning';
import { restock } from './restock';

export type { SystemContext } from './context';

export function runSystems(ctx: SystemContext): void {
	generateOrders(ctx);
	demand(ctx);
	chargingPolicy(ctx);
	allocate(ctx);
	progress(ctx);
	planPaths(ctx);
	resolveDeadlocks(ctx);
	move(ctx);
	chargeEnergy(ctx);
	restock(ctx);
}
