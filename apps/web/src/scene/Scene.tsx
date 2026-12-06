import type { ReadyMessage } from '@manufact/protocol';
import { DEFAULT_SETTINGS } from '@manufact/sim-core';
import type { Bridge } from '../state/bridge';
import { Fixtures } from './Fixtures';
import { Floor } from './Floor';
import { Highlights } from './Highlights';
import { Paths } from './Paths';
import { Pods } from './Pods';
import { Robots } from './Robots';

/** The warehouse as loaded: lights, floor, fixtures, pods and robots. */
export function Scene({ ready, bridge }: { ready: ReadyMessage; bridge: Bridge }) {
	const { world, scenario } = ready;
	const robots = scenario.settings.robots ?? DEFAULT_SETTINGS.robots;
	return (
		<>
			<hemisphereLight args={['#dfe7ff', '#1c2029', 1.1]} />
			<directionalLight position={[30, 50, 20]} intensity={1.4} />
			<Floor layout={world.layout} />
			<Fixtures world={world} />
			<Pods world={world} bridge={bridge} />
			<Robots grid={world.layout} count={robots} bridge={bridge} />
			<Paths layout={world.layout} />
			<Highlights world={world} bridge={bridge} />
		</>
	);
}
