import type { GridSize } from '@manufact/layouts';
import { floorExtent } from '@manufact/layouts';

/** Vertical field of view of the main camera, in degrees. */
export const CAMERA_FOV = 50;

/** Direction from the floor's centre towards the camera: an elevated three-quarter view. */
const VIEW_DIRECTION = normalize([0.6, 0.7, 0.8]);

export interface SceneConfig {
	/** Camera position, looking at the floor's centre (the origin). */
	camera: [x: number, y: number, z: number];
	/** Vertical field of view, in degrees. */
	fov: number;
	/** Floor footprint in metres. */
	floor: { x: number; z: number };
	cellSize: number;
}

/**
 * Frames the whole floor at the given viewport aspect ratio (width / height). The camera backs
 * off until the floor's bounding sphere fits the narrower of the horizontal and vertical fields
 * of view, so portrait screens see the whole floor too.
 */
export function sceneConfig(grid: GridSize, aspect = 16 / 9, fov = CAMERA_FOV): SceneConfig {
	if (!(aspect > 0) || !Number.isFinite(aspect)) throw new RangeError(`aspect must be a finite positive number, got ${aspect}`);
	const floor = floorExtent(grid);
	const radius = Math.hypot(floor.x, floor.z) / 2;
	const vfov = (fov * Math.PI) / 180;
	const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
	const distance = radius / Math.sin(Math.min(vfov, hfov) / 2);
	const [x, y, z] = VIEW_DIRECTION;
	return { camera: [x * distance, y * distance, z * distance], fov, floor, cellSize: grid.cellSize };
}

function normalize([x, y, z]: [number, number, number]): [number, number, number] {
	const len = Math.hypot(x, y, z);
	return [x / len, y / len, z / len];
}
