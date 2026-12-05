/**
 * Facility layout presets and generators. M1 adds the tote goods-to-person grid generator;
 * for now this holds the preset sizes the web app and headless runner share.
 */

export type LayoutPreset = 'small' | 'medium' | 'large';

export interface GridSize {
	/** Cells along the x axis. */
	width: number;
	/** Cells along the z axis. */
	depth: number;
	/** Edge length of one cell, in metres. */
	cellSize: number;
}

const PRESETS: Record<LayoutPreset, GridSize> = {
	small: { width: 24, depth: 16, cellSize: 1.2 },
	medium: { width: 48, depth: 32, cellSize: 1.2 },
	large: { width: 96, depth: 64, cellSize: 1.2 }
};

export const LAYOUT_PRESETS = Object.keys(PRESETS) as LayoutPreset[];

/** Grid dimensions for a preset. Returns a copy so callers can't mutate the preset. */
export function gridSize(preset: LayoutPreset): GridSize {
	return { ...PRESETS[preset] };
}

/** Floor footprint in metres. */
export function floorExtent({ width, depth, cellSize }: GridSize): { x: number; z: number } {
	return { x: width * cellSize, z: depth * cellSize };
}
