import { cellIndex, type Layout } from '@manufact/layouts';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Color, type InstancedMesh, PlaneGeometry } from 'three';
import { useApp } from '../state/store';
import { heatColor, worldX, worldZ, writeTransform, ZONE_COLORS } from './layout3d';
import { clearOnClick } from './pick';

/**
 * One tile per cell, coloured by zone, in a single instanced mesh. With the heat overlay on, each
 * tile is tinted by how many reservation holds it has over the next 30 sim-seconds.
 */
export function Floor({ layout }: { layout: Layout }) {
	const ref = useRef<InstancedMesh>(null);
	const count = layout.width * layout.depth;
	const heat = useApp((s) => s.overlay?.heat ?? null);
	/** Zone colours per tile, as the mesh stores them, to restore when the heat overlay goes off. */
	const base = useRef(new Float32Array(0));
	const geometry = useMemo(() => new PlaneGeometry(layout.cellSize * 0.94, layout.cellSize * 0.94).rotateX(-Math.PI / 2), [layout]);
	useEffect(() => () => geometry.dispose(), [geometry]);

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
		if (mesh.instanceColor) {
			mesh.instanceColor.needsUpdate = true;
			base.current = Float32Array.from(mesh.instanceColor.array);
		}
		mesh.computeBoundingSphere();
	}, [layout]);

	useEffect(() => {
		const colors = ref.current?.instanceColor;
		if (!colors || base.current.length !== count * 3) return;
		if (heat && heat.length === count) {
			for (let i = 0; i < count; i++) heatColor(base.current, heat[i] as number, colors.array, i * 3);
		} else colors.array.set(base.current);
		colors.needsUpdate = true;
	}, [heat, count]);

	return (
		<instancedMesh ref={ref} args={[geometry, undefined, count]} name="floor" onClick={clearOnClick}>
			<meshStandardMaterial roughness={0.9} />
		</instancedMesh>
	);
}
