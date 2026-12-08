/**
 * The congestion demo in the page. The floor, chargers and robots are drawn by the shared scene;
 * this adds what makes the demo readable: a beacon above the primary robot (the one crossing west
 * to east) that follows it, and rings on the two chargers at the ends of its row.
 */
import type { CongestionWorld } from '@manufact/protocol';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { ConeGeometry, type Mesh, RingGeometry } from 'three';
import { blendFactor, blendRobot, findRobot, worldX, worldZ } from '../../scene/layout3d';
import type { Bridge } from '../../state/bridge';
import type { FacilityUI } from '../index';
import { FACILITY_LABELS } from '../presets';

/** The primary robot's colour: its beacon and the rings at the ends of its row. */
export const PRIMARY_COLOR = '#ff4fd8';

export const congestionUI: FacilityUI = {
	kind: 'congestion',
	label: FACILITY_LABELS.congestion,
	Layers: ({ world, bridge }) =>
		world.facility === 'congestion' ? (
			<>
				<PrimaryEnds world={world} />
				<PrimaryBeacon world={world} bridge={bridge} />
			</>
		) : null
};

/** Rings on the chargers at the west and east ends of the primary robot's row. */
function PrimaryEnds({ world }: { world: CongestionWorld }) {
	const { layout } = world;
	const geometry = useMemo(() => new RingGeometry(layout.cellSize * 0.32, layout.cellSize * 0.46, 32).rotateX(-Math.PI / 2), [layout]);
	useEffect(() => () => geometry.dispose(), [geometry]);
	const floor = layout.congestion;
	if (!floor) return null;
	const ends = [layout.chargers[floor.west], layout.chargers[floor.east]].filter((c) => c !== undefined);
	return (
		<>
			{ends.map((c) => (
				<mesh key={`${c.x}:${c.z}`} geometry={geometry} position={[worldX(layout, c.x), 0.03, worldZ(layout, c.z)]} raycast={() => null}>
					<meshBasicMaterial color={PRIMARY_COLOR} />
				</mesh>
			))}
		</>
	);
}

/** A cone pointing down at the primary robot, following it every frame. */
function PrimaryBeacon({ world, bridge }: { world: CongestionWorld; bridge: Bridge }) {
	const ref = useRef<Mesh>(null);
	const { layout } = world;
	const geometry = useMemo(() => new ConeGeometry(layout.cellSize * 0.22, layout.cellSize * 0.5, 16).rotateX(Math.PI), [layout]);
	useEffect(() => () => geometry.dispose(), [geometry]);
	useFrame(() => {
		const mesh = ref.current;
		const { prev, curr } = bridge.frames;
		if (!mesh) return;
		const i = curr && world.primaryRobotId !== null ? findRobot(curr.robots, world.primaryRobotId) : -1;
		mesh.visible = i >= 0;
		if (!curr || i < 0) return;
		const f = prev ? blendFactor(prev.at, curr.at, performance.now()) : 1;
		const pose = blendRobot(prev?.robots ?? null, curr.robots, i, f);
		mesh.position.set(worldX(layout, pose.x), 1.3 + 0.1 * Math.sin(performance.now() / 250), worldZ(layout, pose.z));
	});
	return (
		<mesh ref={ref} geometry={geometry} raycast={() => null}>
			<meshBasicMaterial color={PRIMARY_COLOR} />
		</mesh>
	);
}
