import { F, type FaultView, ROBOT_STRIDE, type StaticWorld } from '@manufact/protocol';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { CylinderGeometry, type InstancedMesh, RingGeometry } from 'three';
import type { Bridge } from '../state/bridge';
import { standingPallet, useApp } from '../state/store';
import { panelFaults } from '../ui/faults';
import { blendFactor, blendRobot, findRobot, floorSphere, worldX, worldZ, writeTransform } from './layout3d';

/** Markers drawn at most. */
const MAX_MARKERS = 128;
const POST_HEIGHT = 2.2;

/**
 * A red ring and a tall red post at everything with a fault in effect: on a robot (following it),
 * a pod (where it lies or rides) or a station. Several faults on one spot share a marker.
 */
export function FaultMarkers({ world, bridge }: { world: StaticWorld; bridge: Bridge }) {
	const rings = useRef<InstancedMesh>(null);
	const posts = useRef<InstancedMesh>(null);
	const faults = useApp((s) => s.faults);
	const dropped = useApp((s) => s.droppedPods);
	const { layout } = world;
	const geometries = useMemo(
		() => ({
			ring: new RingGeometry(layout.cellSize * 0.62, layout.cellSize * 0.74, 32).rotateX(-Math.PI / 2),
			post: new CylinderGeometry(0.06, 0.06, POST_HEIGHT, 8).translate(0, POST_HEIGHT / 2, 0)
		}),
		[layout]
	);
	useEffect(
		() => () => {
			geometries.ring.dispose();
			geometries.post.dispose();
		},
		[geometries]
	);
	const active = useMemo(() => panelFaults(faults, 0).active, [faults]);
	// Where a pod rests when nothing carries it: a tote pod's home; a pallet wherever it stands now.
	const homes = useMemo(() => new Map(world.facility === 'toteG2P' ? world.pods.map((p) => [p.id, p.home]) : []), [world]);
	const stations = useMemo(() => new Map(world.stations.map((s) => [s.id, s.cell])), [world]);
	const lying = useMemo(() => new Map(dropped.map((p) => [p.id, p.cell])), [dropped]);

	useFrame(() => {
		const r = rings.current;
		const p = posts.current;
		if (!r || !p) return;
		const { prev, curr } = bridge.frames;
		const f = curr && prev ? blendFactor(prev.at, curr.at, performance.now()) : 1;
		const robotAt = (i: number) => blendRobot(prev?.robots ?? null, (curr as NonNullable<typeof curr>).robots, i, f);
		const where = (fault: FaultView): { x: number; z: number } | undefined => {
			const { kind, id } = fault.target;
			if (kind === 'station') return stations.get(id);
			if (kind === 'robot') {
				if (!curr) return fault.cell ?? undefined;
				const i = findRobot(curr.robots, id);
				return i >= 0 ? robotAt(i) : undefined;
			}
			if (kind === 'pod') {
				const down = lying.get(id);
				if (down) return down;
				if (curr)
					for (let i = 0; i * ROBOT_STRIDE < curr.robots.length; i++) if (curr.robots[i * ROBOT_STRIDE + F.pod] === id) return robotAt(i);
				return homes.get(id) ?? standingPallet(id);
			}
			return undefined;
		};
		const seen = new Set<string>();
		let n = 0;
		for (const fault of active) {
			if (n >= MAX_MARKERS) break;
			const key = `${fault.target.kind}:${fault.target.id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const cell = where(fault);
			if (!cell) continue;
			const x = worldX(layout, cell.x);
			const z = worldZ(layout, cell.z);
			writeTransform(r.instanceMatrix.array, n, x, 0.03, z, 0);
			writeTransform(p.instanceMatrix.array, n, x + layout.cellSize * 0.4, 0, z - layout.cellSize * 0.4, 0);
			n++;
		}
		r.count = n;
		p.count = n;
		r.instanceMatrix.needsUpdate = true;
		p.instanceMatrix.needsUpdate = true;
		r.boundingSphere = floorSphere(layout);
		p.boundingSphere = floorSphere(layout);
	});

	return (
		<group name="fault-markers">
			<instancedMesh ref={rings} args={[geometries.ring, undefined, MAX_MARKERS]} frustumCulled={false} raycast={() => null}>
				<meshBasicMaterial color="#ff4d4f" />
			</instancedMesh>
			<instancedMesh ref={posts} args={[geometries.post, undefined, MAX_MARKERS]} frustumCulled={false} raycast={() => null}>
				<meshBasicMaterial color="#ff4d4f" />
			</instancedMesh>
		</group>
	);
}
