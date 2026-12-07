/**
 * Plain-language lines for the inspector's timeline. `describeEvent` covers every event type (the
 * switch is exhaustive, so a new type fails the type check until it is described here).
 */
import { type EntityRef, FAULT_CATALOG, type SimEvent } from '@manufact/sim-core';
import { formatClock } from './format';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const name = (ref: EntityRef) => `${ref.kind} ${ref.id}`;

/** Other entities the event names, besides `subject`. */
function others(event: SimEvent, subject: EntityRef | null): EntityRef[] {
	return event.refs.filter((r) => !(subject && r.kind === subject.kind && r.id === subject.id));
}

/** What happened, from the point of view of `subject` (the entity whose timeline it is). */
export function describeEvent(event: SimEvent, subject: EntityRef | null = null): string {
	const with_ = (prefix: string) => {
		const rest = others(event, subject).filter((r) => r.kind !== 'task');
		return rest.length === 0 ? prefix : `${prefix} (${rest.map(name).join(', ')})`;
	};
	switch (event.type) {
		case 'SimStarted':
			return `Simulation started, seed ${event.seed}`;
		case 'CommandApplied':
			return `Command: ${event.command.type}`;
		case 'OrderCreated':
			return `Order created: ${event.lines} line${event.lines === 1 ? '' : 's'}${event.priority > 0 ? ', express' : ''}`;
		case 'OrderStatusChanged':
			return with_(`Order ${event.from} → ${event.to}`);
		case 'OrderRerouted':
			return with_(`Moved from station ${event.from} to station ${event.to}`);
		case 'TaskRerouted':
			return with_(`Trip sent on to station ${event.to} (station ${event.from} down)`);
		case 'PodAssigned':
			return with_(`Pod sent to station ${event.stationId}`);
		case 'RobotArrived':
			return `Arrived at (${event.x}, ${event.z})`;
		case 'ItemPicked':
			return with_(`Picked ${event.qty} × SKU ${event.skuId}`);
		case 'FaultInjected':
			return with_(`${FAULT_CATALOG[event.fault].label}${event.source === 'random' ? ' (random)' : ''}`);
		case 'FaultDetected':
			return with_(`${FAULT_CATALOG[event.fault].label} detected`);
		case 'FaultRecovering':
			return with_(`${FAULT_CATALOG[event.fault].label}: repair started`);
		case 'FaultResolved':
			return with_(`${FAULT_CATALOG[event.fault].label} ${event.cancelled ? 'cancelled' : 'resolved'}`);
		case 'TechnicianDispatched':
			return with_(`Technician sent for ${FAULT_CATALOG[event.fault].label.toLowerCase()}`);
		case 'OrderShipped':
			return event.late ? 'Shipped, late' : 'Shipped';
		case 'PackVerified':
			return with_(event.ok ? 'Pack scan passed' : `Pack scan failed: ${event.reason ?? 'mismatch'}`);
		case 'TaskCreated':
			return with_(`Task created: ${event.kind}`);
		case 'TaskAssigned':
			return with_(`Task assigned: ${event.kind}`);
		case 'TaskCompleted':
			return with_(`Task done: ${event.kind}${event.kind === 'fetchPod' ? `, ${event.picks} pick${event.picks === 1 ? '' : 's'}` : ''}`);
		case 'TaskReleased':
			return with_(`Task given back: ${event.kind} (${event.reason})`);
		case 'PodLifted':
			return with_('Pod lifted');
		case 'PodLowered':
			return with_('Pod set down');
		case 'ChargingStarted':
			return with_(`Charging from ${pct(event.battery)}`);
		case 'ChargingFinished':
			return with_(`Charged to ${pct(event.battery)}`);
		case 'BatteryDepleted':
			return 'Battery ran flat';
		case 'RobotStopped':
			return with_(`Stopped: ${FAULT_CATALOG[event.fault].label.toLowerCase()}`);
		case 'RobotStuck':
			return `Stuck since tick ${event.sinceTick}`;
		case 'DeadlockDetected':
			return `Deadlock among robots ${event.robots.join(', ')}`;
		case 'RobotYielded':
			return `Made way for robot ${event.forRobot}`;
		case 'GraspFailed':
			return with_(`Grasp failed, attempt ${event.attempt}`);
		case 'BinCounted':
			return with_(`Cycle count: bin record ${event.before} → ${event.after}`);
		case 'ToteSolved':
			return with_(
				`Problem-solve desk: ${event.writtenOff} written off${event.missing > 0 ? `, ${event.missing} to re-pick` : ', back to packing'}`
			);
		case 'ToteMerged':
			return with_(`Re-pick of ${event.units} merged, back to packing`);
		case 'BinRestocked':
			return `Bin restocked with ${event.qty}${event.recounted ? ', recounted' : ''}`;
		case 'TrailerArrived':
			return with_(event.kind === 'inbound' ? `Inbound trailer docked, ${event.pallets} pallets` : 'Outbound trailer docked');
		case 'TrailerDeparted':
			return with_(event.kind === 'inbound' ? 'Inbound trailer left, empty' : `Outbound trailer left, ${event.orders} orders aboard`);
		case 'PalletEmptied':
			return with_(`Pallet depalletized: ${event.cases} cases onto the conveyor`);
		case 'PalletBuilt':
			return with_(`Pallet built: ${event.cases} cases`);
		case 'PalletLoaded':
			return with_('Pallet loaded onto the trailer');
		case 'CaseDamaged':
			return with_(`Damaged case of SKU ${event.skuId} written off`);
	}
}

export interface TimelineRow {
	seq: number;
	time: string;
	text: string;
}

export function timelineRows(events: readonly SimEvent[], subject: EntityRef, tickMs: number): TimelineRow[] {
	return events.map((e) => ({ seq: e.seq, time: formatClock(e.tick, tickMs).replace('Day 1 · ', ''), text: describeEvent(e, subject) }));
}
