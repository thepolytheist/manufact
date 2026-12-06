import { cellIndex, type Layout } from '@manufact/layouts';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { Color, type InstancedMesh, PlaneGeometry } from 'three';
import { worldX, worldZ, writeTransform, ZONE_COLORS } from './layout3d';
import { clearOnClick } from './pick';

/** One tile per cell, coloured by zone, in a single instanced mesh. */
export function Floor({ layout }: { layout: Layout }) {
	const ref = useRef<InstancedMesh>(null);
	const count = layout.width * layout.depth;
	const geometry = useMemo(() => new PlaneGeometry(layout.cellSize * 0.94, layout.cellSize * 0.94).rotateX(-Math.PI / 2), [layout]);

	useLayoutEffect(() => {
		const mesh = ref.current;
		if (!mesh) return;
		const color = new Color();
		for (let z = 0; z < layout.depth; z++) {
			for (let x = 0; x < layout.width; x++) {
				const i = cellIndex(layout, { x, z });
				writeTransform(mesh.instanceMatrix.array, i, worldX(layout, x), 0, worldZ(layout, z), 0);
				mesh.setColorAt(i, color.set(ZONE_COLORS[layout.zones[i] ?? 'blocked']));
			}
		}
		mesh.instanceMatrix.needsUpdate = true;
		if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
		mesh.computeBoundingSphere();
	}, [layout]);

	return (
		<instancedMesh ref={ref} args={[geometry, undefined, count]} name="floor" onClick={clearOnClick}>
			<meshStandardMaterial roughness={0.9} />
		</instancedMesh>
	);
}
