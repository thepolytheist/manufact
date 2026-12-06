import type { StaticWorld } from '@manufact/protocol';
import type { EntityRef } from '@manufact/sim-core';
import { STATION_COLORS, worldX, worldZ } from './layout3d';
import { selectOnClick } from './pick';

/** Selects the fixture whose group or mesh carries a `ref` in its userData. */
const onClick = selectOnClick((e) => {
	for (let o: typeof e.object | null = e.object; o; o = o.parent) if (o.userData.ref) return o.userData.ref as EntityRef;
	return null;
});

/** Stations and chargers: a few plain meshes each. */
export function Fixtures({ world }: { world: StaticWorld }) {
	const { layout } = world;
	const size = layout.cellSize;
	return (
		<group name="fixtures" onClick={onClick}>
			{world.stations.map((s) => {
				const x = worldX(layout, s.cell.x);
				const z = worldZ(layout, s.cell.z);
				const color = STATION_COLORS[s.kind];
				return s.kind === 'pick' ? (
					// An arch the robot drives under to present its pod.
					<group key={s.id} position={[x, 0, z]} userData={{ ref: { kind: 'station', id: s.id } }}>
						<mesh position={[-size * 0.47, 1.25, 0]}>
							<boxGeometry args={[0.08, 2.5, 0.08]} />
							<meshStandardMaterial color={color} />
						</mesh>
						<mesh position={[size * 0.47, 1.25, 0]}>
							<boxGeometry args={[0.08, 2.5, 0.08]} />
							<meshStandardMaterial color={color} />
						</mesh>
						<mesh position={[0, 2.5, 0]}>
							<boxGeometry args={[size, 0.1, 0.1]} />
							<meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.3} />
						</mesh>
					</group>
				) : (
					// A pack or ship table.
					<mesh key={s.id} position={[x, 0.45, z]} userData={{ ref: { kind: 'station', id: s.id } }}>
						<boxGeometry args={[size * 0.8, 0.9, size * 0.6]} />
						<meshStandardMaterial color={color} />
					</mesh>
				);
			})}
			{world.chargers.map((c) => (
				<mesh
					key={c.id}
					position={[worldX(layout, c.cell.x), 0.25, worldZ(layout, c.cell.z) - size * 0.42]}
					userData={{ ref: { kind: 'charger', id: c.id } }}
				>
					<boxGeometry args={[size * 0.5, 0.5, 0.12]} />
					<meshStandardMaterial color="#2ec4d6" emissive="#2ec4d6" emissiveIntensity={0.25} />
				</mesh>
			))}
		</group>
	);
}
