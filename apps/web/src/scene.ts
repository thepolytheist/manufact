import type { GridSize } from '@manufact/layouts';
import { floorExtent } from '@manufact/layouts';

export interface SceneConfig {
	/** Camera position, looking at the floor's centre. */
	camera: [x: number, y: number, z: number];
	/** Floor footprint in metres. */
	floor: { x: number; z: number };
	cellSize: number;
}

/** Frames the whole floor from an elevated three-quarter view. */
export function sceneConfig(grid: GridSize): SceneConfig {
	const floor = floorExtent(grid);
	const span = Math.max(floor.x, floor.z);
	return { camera: [span * 0.6, span * 0.7, span * 0.8], floor, cellSize: grid.cellSize };
}
