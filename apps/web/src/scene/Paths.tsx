import type { Layout } from '@manufact/layouts';
import { useEffect, useMemo } from 'react';
import { BufferAttribute, BufferGeometry } from 'three';
import { useApp } from '../state/store';
import { writePathVertices } from './layout3d';

/** Segments the path overlay can draw: plenty for 200 robots crossing the large floor. */
const MAX_SEGMENTS = 30_000;

/**
 * Every robot's remaining planned path as one line geometry. Its buffer is allocated once and
 * rewritten in place when a new overlay arrives (about twice a second); renders draw only the
 * written part.
 */
export function Paths({ layout }: { layout: Layout }) {
	const paths = useApp((s) => s.overlay?.paths ?? null);
	const geometry = useMemo(() => {
		const g = new BufferGeometry();
		g.setAttribute('position', new BufferAttribute(new Float32Array(MAX_SEGMENTS * 6), 3));
		g.setDrawRange(0, 0);
		return g;
	}, []);

	useEffect(() => {
		const position = geometry.getAttribute('position') as BufferAttribute;
		const n = paths ? writePathVertices(layout, paths, position.array as Float32Array, 0.06) : 0;
		position.clearUpdateRanges();
		position.addUpdateRange(0, n * 6);
		position.needsUpdate = true;
		geometry.setDrawRange(0, n * 2);
	}, [paths, layout, geometry]);

	useEffect(() => () => geometry.dispose(), [geometry]);

	return (
		<lineSegments geometry={geometry} frustumCulled={false} raycast={() => null}>
			<lineBasicMaterial color="#7fd1ff" transparent opacity={0.85} />
		</lineSegments>
	);
}
