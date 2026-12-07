/** Tote goods-to-person in the page: the layers only its floor has, the pick and pack fixtures and the shelf pods. */
import { Fixtures } from '../../scene/Fixtures';
import { Pods } from '../../scene/Pods';
import type { FacilityUI } from '../index';
import { FACILITY_LABELS } from '../presets';

export const toteUI: FacilityUI = {
	kind: 'toteG2P',
	label: FACILITY_LABELS.toteG2P,
	Layers: ({ world, bridge }) =>
		world.facility === 'toteG2P' ? (
			<>
				<Fixtures world={world} />
				<Pods world={world} bridge={bridge} />
			</>
		) : null
};
