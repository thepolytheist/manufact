import { F, ROBOT_STRIDE, type StaticWorld } from '@manufact/protocol';
import type { EntityRef } from '@manufact/sim-core';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { type InstancedMesh, RingGeometry } from 'three';
import type { Bridge } from '../state/bridge';
import { standingPallet, useApp } from '../state/store';
import { blendFactor, blendRobot, findRobot, floorSphere, worldX, worldZ, writeTransform } from './layout3d';

/** Rings drawn at most: the selection plus an order's robots and pods. */
const MAX_RINGS = 64;

/**
 * A ring on the floor under the selected entity, and under every robot and pod serving a selected
 * order. Rings follow moving robots and carried pods every frame.
 */
export function Highlights({ world, bridge }: { world: StaticWorld; bridge: Bridge }) {
	const ref = useRef<InstancedMesh>(null);
	const selection = useApp((s) => s.selection);
	const inspect = useApp((s) => s.inspect);
	const { layout } = world;
	const geometry = useMemo(() => new RingGeometry(layout.cellSize * 0.5, layout.cellSize * 0.62, 32).rotateX(-Math.PI / 2), [layout]);
	useEffect(() => () => geometry.dispose(), [geometry]);
	// Where a pod rests when nothing carries it: a tote pod's home; a pallet wherever it stands now.
	const homes = useMemo(() => new Map(world.facility === 'toteG2P' ? world.pods.map((p) => [p.id, p.home]) : []), [world]);
	const fixtures = useMemo(() => {
		const m = new Map<string, { x: number; z: number }>();
		for (const s of world.stations) m.set(`station:${s.id}`, s.cell);
		for (const c of world.chargers) m.set(`charger:${c.id}`, c.cell);
		return m;
	}, [world]);

	const targets = useMemo(() => {
		const out: EntityRef[] = [];
		if (selection && selection.kind !== 'order') out.push(selection);
		const view = inspect?.view;
		if (view?.entity === 'order') {
			for (const id of view.robots) out.push({ kind: 'robot', id });
			for (const id of view.pods) out.push({ kind: 'pod', id });
			if (view.order.stationId !== null) out.push({ kind: 'station', id: view.order.stationId });
		}
		return out.slice(0, MAX_RINGS);
	}, [selection, inspect]);

	useFrame(() => {
		const mesh = ref.current;
		if (!mesh) return;
		const { prev, curr } = bridge.frames;
		const f = curr && prev ? blendFactor(prev.at, curr.at, performance.now()) : 1;
		/** Where a robot is drawn now, by its position in the frame. */
		const robotAt = (i: number) => blendRobot(prev?.robots ?? null, (curr as NonNullable<typeof curr>).robots, i, f);
		let n = 0;
		for (const t of targets) {
			let cell: { x: number; z: number } | undefined;
			if (t.kind === 'robot' && curr) {
				const i = findRobot(curr.robots, t.id);
				if (i >= 0) cell = robotAt(i);
			} else if (t.kind === 'pod') {
				cell = useApp.getState().droppedPods.find((p) => p.id === t.id)?.cell ?? homes.get(t.id) ?? standingPallet(t.id);
				if (curr) {
					for (let i = 0; i * ROBOT_STRIDE < curr.robots.length; i++) {
						if (curr.robots[i * ROBOT_STRIDE + F.pod] === t.id) cell = robotAt(i);
					}
				}
			} else cell = fixtures.get(`${t.kind}:${t.id}`);
			if (!cell) continue;
			writeTransform(mesh.instanceMatrix.array, n++, worldX(layout, cell.x), 0.02, worldZ(layout, cell.z), 0);
		}
		mesh.count = n;
		mesh.instanceMatrix.needsUpdate = true;
		mesh.boundingSphere = floorSphere(layout);
	});

	return (
		<instancedMesh ref={ref} args={[geometry, undefined, MAX_RINGS]} frustumCulled={false} raycast={() => null}>
			<meshBasicMaterial color="#ffd166" />
		</instancedMesh>
	);
}
