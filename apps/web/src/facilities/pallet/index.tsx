/**
 * Pallet shipping in the page: dock doors with their trailers, the depalletizers and palletizers,
 * the overhead conveyor and the case buffer, and the pallets themselves, standing at a dock or
 * station or riding on a forklift's forks.
 */
import { F, type PalletWorld, ROBOT_STRIDE, type StaticWorld } from '@manufact/protocol';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { BoxGeometry, type InstancedMesh } from 'three';
import { Fixtures } from '../../scene/Fixtures';
import { blendFactor, blendRobot, floorSphere, STATION_COLORS, worldX, worldZ, writeTransform, yawOf } from '../../scene/layout3d';
import { selectOnClick } from '../../scene/pick';
import type { Bridge } from '../../state/bridge';
import { useApp } from '../../state/store';
import type { FacilityUI } from '../index';
import { FACILITY_LABELS } from '../presets';

/** Most pallets drawn at once; a floor holds far fewer. */
const MAX_PALLETS = 512;
const PALLET = { width: 1.1, height: 0.9 };
/** Pallet centre height on the forks, at a fork height from 0 to 1. */
const palletY = (lift: number) => 0.15 + PALLET.height / 2 + lift * 0.4;
/** A raycast that hits nothing: for meshes drawn above or around others that should stay clickable. */
const noHit = () => {};
/** Height of the overhead conveyor. */
const BELT_Y = 2.6;

export const palletUI: FacilityUI = {
	kind: 'palletShip',
	label: FACILITY_LABELS.palletShip,
	Layers: ({ world, bridge }) =>
		world.facility === 'palletShip' ? (
			<>
				<Fixtures world={world} />
				<Trailers world={world} />
				<Conveyor world={world} />
				<Pallets world={world} bridge={bridge} />
			</>
		) : null
};

/** Every pallet as one instanced mesh, written each frame: they come and go, so instances are given out in draw order. */
function Pallets({ world, bridge }: { world: StaticWorld; bridge: Bridge }) {
	const ref = useRef<InstancedMesh>(null);
	const ids = useRef<number[]>([]);
	const { layout } = world;
	const geometry = useMemo(() => new BoxGeometry(PALLET.width, PALLET.height, PALLET.width), []);
	useEffect(() => () => geometry.dispose(), [geometry]);
	useEffect(() => {
		if (ref.current) ref.current.boundingSphere = floorSphere(layout);
	}, [layout]);

	useFrame(() => {
		const mesh = ref.current;
		if (!mesh) return;
		const { prev, curr } = bridge.frames;
		const out = mesh.instanceMatrix.array;
		const drawn: number[] = [];
		const carried = new Set<number>();
		if (curr) {
			const f = prev ? blendFactor(prev.at, curr.at, performance.now()) : 1;
			for (let r = 0; r * ROBOT_STRIDE < curr.robots.length && drawn.length < MAX_PALLETS; r++) {
				const id = curr.robots[r * ROBOT_STRIDE + F.pod] as number;
				if (id < 0) continue;
				const pose = blendRobot(prev?.robots ?? null, curr.robots, r, f);
				writeTransform(out, drawn.length, worldX(layout, pose.x), palletY(pose.lift), worldZ(layout, pose.z), yawOf(pose.heading));
				drawn.push(id);
				carried.add(id);
			}
		}
		const state = useApp.getState();
		const lying = new Map(state.droppedPods.map((p) => [p.id, p.cell]));
		for (const p of state.pallet?.pallets ?? []) {
			if (carried.has(p.id) || drawn.length >= MAX_PALLETS) continue;
			const down = lying.has(p.id);
			writeTransform(out, drawn.length, worldX(layout, p.cell.x), PALLET.height / 2, worldZ(layout, p.cell.z), down ? 0.4 : 0);
			drawn.push(p.id);
		}
		ids.current = drawn;
		mesh.count = drawn.length;
		mesh.instanceMatrix.needsUpdate = true;
	});

	return (
		<instancedMesh
			ref={ref}
			args={[geometry, undefined, MAX_PALLETS]}
			name="pallets"
			onClick={selectOnClick((e) => {
				const id = e.instanceId === undefined ? undefined : ids.current[e.instanceId];
				return id === undefined ? null : { kind: 'pod', id };
			})}
		>
			<meshStandardMaterial color="#c8a46e" roughness={0.85} />
		</instancedMesh>
	);
}

/** A trailer box backed onto each dock door that has one, just outside the south wall. */
function Trailers({ world }: { world: PalletWorld }) {
	const trailers = useApp((s) => s.pallet?.trailers);
	const tick = useApp((s) => s.clock.tick);
	const { layout } = world;
	const size = layout.cellSize;
	const docks = useMemo(() => new Map(world.stations.map((s) => [s.id, s])), [world]);
	return (
		<group name="trailers">
			{(trailers ?? []).map((t) => {
				const dock = t.dockId === null ? undefined : docks.get(t.dockId);
				if (!dock || t.arriveTick > tick) return null;
				const length = size * 3;
				return (
					<mesh
						key={t.id}
						position={[worldX(layout, dock.cell.x), 1.4, worldZ(layout, dock.cell.z) + size / 2 + length / 2 + 0.1]}
						userData={{ ref: { kind: 'trailer', id: t.id } }}
						onClick={selectOnClick(() => ({ kind: 'trailer', id: t.id }))}
					>
						<boxGeometry args={[size * 0.9, 2.6, length]} />
						<meshStandardMaterial color={STATION_COLORS[t.kind]} roughness={0.6} />
					</mesh>
				);
			})}
		</group>
	);
}

/**
 * The overhead conveyor (a belt from each depalletizer and palletizer down to the buffer) and the
 * case buffer's racks, filled to how full the buffer is. Red while the conveyor is jammed.
 * Clicking the buffer's cases selects the conveyor station, whose faults are the jams. The belts
 * and the see-through rack frame ignore clicks, so forklifts beneath and behind them stay clickable.
 */
function Conveyor({ world }: { world: PalletWorld }) {
	const buffer = useApp((s) => s.pallet?.buffer);
	const { layout } = world;
	const area = layout.pallet?.buffer;
	const conveyor = world.stations.find((s) => s.kind === 'conveyor');
	if (!area || !conveyor) return null;
	const ref = { kind: 'station' as const, id: conveyor.id };
	const select = selectOnClick(() => ref);
	const size = layout.cellSize;
	const color = buffer?.jammed ? '#e5484d' : STATION_COLORS.conveyor;
	const fill = buffer && buffer.capacity > 0 ? Math.min(1, buffer.cases / buffer.capacity) : 0;
	const cx = (worldX(layout, area.x) + worldX(layout, area.x + area.width - 1)) / 2;
	const cz = (worldZ(layout, area.z) + worldZ(layout, area.z + area.depth - 1)) / 2;
	const w = area.width * size;
	const d = area.depth * size;
	const rackHeight = 2.2;
	return (
		<group name="conveyor" onClick={select}>
			{/* The buffer: a rack frame, filled with cases to its fill level. */}
			<mesh position={[cx, rackHeight / 2, cz]} raycast={noHit}>
				<boxGeometry args={[w * 0.96, rackHeight, d * 0.9]} />
				<meshStandardMaterial color="#5b6573" transparent opacity={0.25} />
			</mesh>
			{fill > 0 && (
				<mesh position={[cx, (rackHeight * fill) / 2, cz]}>
					<boxGeometry args={[w * 0.9, rackHeight * fill, d * 0.8]} />
					<meshStandardMaterial color="#b9925e" />
				</mesh>
			)}
			{/* A belt along the top of the buffer, and one down from each cell station. */}
			<mesh position={[cx, BELT_Y, cz]} raycast={noHit}>
				<boxGeometry args={[w, 0.12, 0.5]} />
				<meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.2} />
			</mesh>
			{world.stations
				.filter((s) => s.kind === 'depal' || s.kind === 'pal')
				.map((s) => {
					const x = worldX(layout, s.cell.x);
					const z0 = worldZ(layout, s.cell.z);
					return (
						<mesh key={s.id} position={[x, BELT_Y, (z0 + cz) / 2]} raycast={noHit}>
							<boxGeometry args={[0.5, 0.12, Math.abs(cz - z0)]} />
							<meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.2} />
						</mesh>
					);
				})}
		</group>
	);
}
