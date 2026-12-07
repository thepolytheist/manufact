/**
 * Runs one tick of a facility's systems, in its order. Each turns the state at tick `now` into
 * the state at `now + 1`; later systems see what earlier ones did.
 */
import type { SimEvent } from '../events';
import type { SystemContext } from './context';

export type { SystemContext } from './context';

export function runSystems(ctx: SystemContext): void {
	// Collect the tick's events as they happen: the log may forget some before the tick ends (with
	// `retainEvents`), and the metrics, which are hashed, must not depend on how many it keeps.
	const tickEvents: SimEvent[] = [];
	const unsubscribe = ctx.events.subscribe((event) => {
		tickEvents.push(event);
	});
	try {
		for (const system of ctx.facility.systems) system(ctx);
	} finally {
		unsubscribe();
	}
	ctx.facility.recordMetrics(ctx, tickEvents);
}
