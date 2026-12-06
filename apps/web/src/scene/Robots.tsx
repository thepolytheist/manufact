import { F, ROBOT_STRIDE } from '@manufact/protocol';
import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { BoxGeometry, InstancedBufferAttribute, type InstancedMesh } from 'three';
import type { Bridge } from '../state/bridge';
import {
	blendFactor,
	blendRobot,
	DIMENSIONS,
	type FloorGrid,
	floorSphere,
	robotColor,
	worldX,
	worldZ,
	writeTransform,
	yawOf
} from './layout3d';
import { selectOnClick } from './pick';

const { robot } = DIMENSIONS;

/**
 * The fleet as two instanced meshes: bodies coloured by state and battery, and a light marker at
 * each robot's front. Poses are blended between the bridge's last two frames every render, written
 * straight into the instance buffers.
 */
export function Robots({ grid, count, bridge }: { grid: FloorGrid; count: number; bridge: Bridge }) {
	const body = useRef<InstancedMesh>(null);
	const marker = useRef<InstancedMesh>(null);
	const geometries = useMemo(
		() => ({
			body: new BoxGeometry(robot.width, robot.height, robot.length).translate(0, robot.height / 2, 0),
			// On top, at the front (north, −z, before rotation).
			marker: new BoxGeometry(robot.width * 0.5, 0.04, robot.length * 0.18).translate(0, robot.height + 0.02, -robot.length * 0.3)
		}),
		[]
	);
	const rgb = useRef<[number, number, number]>([0, 0, 0]);

	useLayoutEffect(() => {
		const b = body.current;
		const m = marker.current;
		if (!b || !m) return;
		b.instanceColor = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
		// Robots roam the whole floor: bound them by it, so clicks are never culled by a stale sphere.
		b.boundingSphere = floorSphere(grid);
		m.boundingSphere = floorSphere(grid);
	}, [grid, count]);

	useFrame(() => {
		const b = body.current;
		const m = marker.current;
		const { prev, curr } = bridge.frames;
		if (!b || !m || !curr) return;
		const f = prev ? blendFactor(prev.at, curr.at, performance.now()) : 1;
		const n = Math.min(count, curr.robots.length / ROBOT_STRIDE);
		for (let i = 0; i < n; i++) {
			const pose = blendRobot(prev?.robots ?? null, curr.robots, i, f);
			const x = worldX(grid, pose.x);
			const z = worldZ(grid, pose.z);
			const yaw = yawOf(pose.heading);
			writeTransform(b.instanceMatrix.array, i, x, 0, z, yaw);
			writeTransform(m.instanceMatrix.array, i, x, 0, z, yaw);
			const o = i * ROBOT_STRIDE;
			robotColor(curr.robots[o + F.state] as number, curr.robots[o + F.battery] as number, rgb.current);
			b.instanceColor?.array.set(rgb.current, i * 3);
		}
		b.count = n;
		m.count = n;
		b.instanceMatrix.needsUpdate = true;
		m.instanceMatrix.needsUpdate = true;
		if (b.instanceColor) b.instanceColor.needsUpdate = true;
	});

	return (
		<group name="robots">
			<instancedMesh
				ref={body}
				args={[geometries.body, undefined, count]}
				frustumCulled={false}
				name="robot-bodies"
				onClick={selectOnClick((e) => {
					const robots = bridge.frames.curr?.robots;
					if (e.instanceId === undefined || !robots) return null;
					return { kind: 'robot', id: robots[e.instanceId * ROBOT_STRIDE + F.id] as number };
				})}
			>
				<meshStandardMaterial roughness={0.5} />
			</instancedMesh>
			<instancedMesh ref={marker} args={[geometries.marker, undefined, count]} frustumCulled={false}>
				<meshStandardMaterial color="#f5f7fa" />
			</instancedMesh>
		</group>
	);
}
