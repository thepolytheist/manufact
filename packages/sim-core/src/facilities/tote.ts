/**
 * Tote goods-to-person: drive units bring shelf pods to pick stations, pickers fill order totes,
 * and totes ride a conveyor to pack verification and shipping. The first facility, and the
 * default one; this module only assembles the parts that already make it up.
 */
import type { FacilityModule } from '../facility';
import { faults } from '../faults';
import { createMetrics, recordMetrics } from '../metrics';
import { ENTITY_KINDS } from '../model';
import { seedProblem, seedWorld } from '../seed';
import { SETTING_KEYS } from '../settings';
import { rows } from '../store';
import { allocate } from '../systems/allocate';
import { chargeEnergy, chargingPolicy } from '../systems/charging';
import { resolveDeadlocks } from '../systems/deadlock';
import { move } from '../systems/motion';
import { generateOrders } from '../systems/orders';
import { packAndShip } from '../systems/packing';
import { planPaths } from '../systems/planning';
import { restock } from '../systems/restock';
import { pickAtStations } from '../systems/stations';
import { wms } from '../systems/wms';
import { progress } from '../tasks/progress';

export const toteG2P: FacilityModule = {
	kind: 'toteG2P',
	name: 'Tote goods-to-person',
	entityKinds: ENTITY_KINDS,
	settingKeys: SETTING_KEYS,
	seedProblem,
	seed(state, layout, stream) {
		seedWorld(state.world, layout, state.settings, stream('inventory'), stream('robots'));
	},
	createMetrics: (world) => createMetrics(rows(world.station).flatMap((s) => (s.kind === 'pick' ? [s.id] : []))),
	systems: [
		generateOrders,
		faults,
		wms,
		chargingPolicy,
		allocate,
		progress,
		pickAtStations,
		planPaths,
		resolveDeadlocks,
		move,
		chargeEnergy,
		packAndShip,
		restock
	],
	recordMetrics,
	onSettings(state) {
		const { picker, pickers } = state.settings;
		rows(state.world.station)
			.filter((s) => s.kind === 'pick')
			.forEach((s, i) => {
				s.picker = pickers[i] ?? picker;
			});
	}
};
