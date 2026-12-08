import { congestionRobots } from '@manufact/layouts';
import type { ReadyMessage } from '@manufact/protocol';
import { DEFAULT_SETTINGS } from '@manufact/sim-core';
import { facilityUI } from '../facilities';
import type { Bridge } from '../state/bridge';
import { E2EHook } from './E2EHook';
import { FaultMarkers } from './FaultMarkers';
import { Floor } from './Floor';
import { Highlights } from './Highlights';
import { Paths } from './Paths';
import { Robots } from './Robots';
import { Technicians } from './Technicians';

/** True when the page was opened for an end-to-end test. */
const E2E = new URLSearchParams(window.location.search).get('e2e') === '1';

/** The warehouse as loaded: lights, the floor, the facility's own layers (for tote, fixtures and pods), and robots. */
export function Scene({ ready, bridge }: { ready: ReadyMessage; bridge: Bridge }) {
	const { world, scenario } = ready;
	// A congestion floor's fleet follows from the floor, not the robots setting.
	const robots = world.facility === 'congestion' ? congestionRobots(world.layout) : (scenario.settings.robots ?? DEFAULT_SETTINGS.robots);
	const { Layers } = facilityUI(world.facility);
	return (
		<>
			<hemisphereLight args={['#dfe7ff', '#1c2029', 1.1]} />
			<directionalLight position={[30, 50, 20]} intensity={1.4} />
			<Floor layout={world.layout} />
			<Layers world={world} bridge={bridge} />
			<Robots grid={world.layout} count={robots} bridge={bridge} />
			<Paths layout={world.layout} />
			<Highlights world={world} bridge={bridge} />
			<FaultMarkers world={world} bridge={bridge} />
			<Technicians grid={world.layout} bridge={bridge} />
			{E2E && <E2EHook layout={world.layout} bridge={bridge} />}
		</>
	);
}
