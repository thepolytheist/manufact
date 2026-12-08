/**
 * Facility layout presets and generators. The tote goods-to-person generator lives in
 * `layout.ts`; this file holds the presets the web app, headless runner and sim share.
 */
import { generateToteG2P, type Layout, type ToteG2POptions } from './layout';

export * from './congestion';
export * from './layout';
export * from './pallet';

export type LayoutPreset = 'small' | 'medium' | 'large';

export interface GridSize {
	/** Cells along the x axis. */
	width: number;
	/** Cells along the z axis. */
	depth: number;
	/** Edge length of one cell, in metres. */
	cellSize: number;
}

const PRESETS: Record<LayoutPreset, ToteG2POptions> = {
	small: { width: 24, depth: 16, cellSize: 1.2, podDensity: 0.8, stations: 2, chargers: 4 },
	medium: { width: 48, depth: 32, cellSize: 1.2, podDensity: 0.8, stations: 4, chargers: 8 },
	large: { width: 96, depth: 64, cellSize: 1.2, podDensity: 0.8, stations: 8, chargers: 16 }
};

export const LAYOUT_PRESETS = Object.keys(PRESETS) as LayoutPreset[];

/** Grid dimensions for a preset. Returns a copy so callers can't mutate the preset. */
export function gridSize(preset: LayoutPreset): GridSize {
	const { width, depth, cellSize } = PRESETS[preset];
	return { width, depth, cellSize };
}

/** Generator options for a preset. Returns a copy, so callers can tweak it before generating. */
export function presetOptions(preset: LayoutPreset): ToteG2POptions {
	return { ...PRESETS[preset] };
}

/** The generated layout for a preset. */
export function presetLayout(preset: LayoutPreset): Layout {
	return generateToteG2P(PRESETS[preset]);
}

/** Floor footprint in metres. */
export function floorExtent({ width, depth, cellSize }: GridSize): { x: number; z: number } {
	return { x: width * cellSize, z: depth * cellSize };
}
