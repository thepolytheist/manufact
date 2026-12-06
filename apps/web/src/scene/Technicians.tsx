import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { CapsuleGeometry, type InstancedMesh } from 'three';
import type { Bridge } from '../state/bridge';
import { useApp } from '../state/store';
import type { FloorGrid } from './layout3d';
import { floorSphere, technicianAt, worldX, worldZ, writeTransform } from './layout3d';

const HEIGHT = 1.0;

/** Technicians as small figures walking between their home and the faults they fix. */
export function Technicians({ grid, bridge }: { grid: FloorGrid; bridge: Bridge }) {
	const ref = useRef<InstancedMesh>(null);
	const technicians = useApp((s) => s.technicians);
	const geometry = useMemo(() => new CapsuleGeometry(0.16, HEIGHT - 0.32, 4, 8).translate(0, HEIGHT / 2, 0), []);
	useEffect(() => () => geometry.dispose(), [geometry]);
	const capacity = Math.max(1, technicians.length);

	useFrame(() => {
		const mesh = ref.current;
		if (!mesh) return;
		const tick = bridge.frames.curr?.tick ?? 0;
		technicians.forEach((t, i) => {
			const at = technicianAt(t, tick);
			// Off-centre, so a technician beside a robot or pod isn't hidden inside it.
			writeTransform(
				mesh.instanceMatrix.array,
				i,
				worldX(grid, at.x) - grid.cellSize * 0.35,
				0,
				worldZ(grid, at.z) + grid.cellSize * 0.35,
				0
			);
		});
		mesh.count = technicians.length;
		mesh.instanceMatrix.needsUpdate = true;
		mesh.boundingSphere = floorSphere(grid);
	});

	return (
		<instancedMesh
			key={capacity}
			ref={ref}
			args={[geometry, undefined, capacity]}
			frustumCulled={false}
			raycast={() => null}
			name="technicians"
		>
			<meshStandardMaterial color="#4cc9f0" />
		</instancedMesh>
	);
}
