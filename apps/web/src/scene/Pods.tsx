import { F, ROBOT_STRIDE, type StaticWorld } from '@manufact/protocol';
import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { BoxGeometry, type InstancedMesh } from 'three';
import type { Bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { blendFactor, blendRobot, DIMENSIONS, floorSphere, podY, worldX, worldZ, writeTransform, yawOf } from './layout3d';
import { selectOnClick } from './pick';

/**
 * Every pod as one instanced mesh. A pod stands on its home cell unless a robot carries it; then
 * it rides on that robot at its lift height. A dropped pod lies on the cell where it fell. Only
 * pods that start or stop riding (or lying) are rewritten.
 */
export function Pods({ world, bridge }: { world: StaticWorld; bridge: Bridge }) {
	const ref = useRef<InstancedMesh>(null);
	const { layout, pods } = world;
	const index = useMemo(() => new Map(pods.map((p, i) => [p.id, i])), [pods]);
	const geometry = useMemo(() => new BoxGeometry(DIMENSIONS.pod.width, DIMENSIONS.pod.height, DIMENSIONS.pod.width), []);
	/** Pods drawn on a robot last frame, by instance index. */
	const riding = useRef(new Set<number>());

	useLayoutEffect(() => {
		const mesh = ref.current;
		if (!mesh) return;
		for (let i = 0; i < pods.length; i++) atHome(mesh, world, i);
		riding.current.clear();
		mesh.instanceMatrix.needsUpdate = true;
		// Carried pods leave storage: bound by the whole floor so clicks on them aren't culled.
		mesh.boundingSphere = floorSphere(layout);
	}, [world, layout, pods]);

	useFrame(() => {
		const mesh = ref.current;
		const { prev, curr } = bridge.frames;
		if (!mesh || !curr) return;
		const f = prev ? blendFactor(prev.at, curr.at, performance.now()) : 1;
		const now = new Set<number>();
		const robots = curr.robots;
		// Dropped pods lie flat where they fell, a little askew.
		for (const pod of useApp.getState().droppedPods) {
			const i = index.get(pod.id);
			if (i === undefined) continue;
			writeTransform(mesh.instanceMatrix.array, i, worldX(layout, pod.cell.x), DIMENSIONS.pod.height / 2, worldZ(layout, pod.cell.z), 0.4);
			now.add(i);
		}
		for (let r = 0; r * ROBOT_STRIDE < robots.length; r++) {
			const podId = robots[r * ROBOT_STRIDE + F.pod] as number;
			const i = podId < 0 ? undefined : index.get(podId);
			if (i === undefined) continue;
			const pose = blendRobot(prev?.robots ?? null, robots, r, f);
			writeTransform(mesh.instanceMatrix.array, i, worldX(layout, pose.x), podY(pose.lift), worldZ(layout, pose.z), yawOf(pose.heading));
			now.add(i);
		}
		for (const i of riding.current) if (!now.has(i)) atHome(mesh, world, i);
		riding.current = now;
		mesh.instanceMatrix.needsUpdate = true;
	});

	return (
		<instancedMesh
			ref={ref}
			args={[geometry, undefined, pods.length]}
			name="pods"
			onClick={selectOnClick((e) => {
				const pod = e.instanceId === undefined ? undefined : pods[e.instanceId];
				return pod ? { kind: 'pod', id: pod.id } : null;
			})}
		>
			<meshStandardMaterial color="#b9925e" roughness={0.8} />
		</instancedMesh>
	);
}

function atHome(mesh: InstancedMesh, world: StaticWorld, i: number): void {
	const pod = world.pods[i];
	if (pod) writeTransform(mesh.instanceMatrix.array, i, worldX(world.layout, pod.home.x), podY(0), worldZ(world.layout, pod.home.z), 0);
}
