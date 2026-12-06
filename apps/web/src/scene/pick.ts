/** Click handling shared by the scene's meshes. */
import type { EntityRef } from '@manufact/sim-core';
import type { ThreeEvent } from '@react-three/fiber';
import { bridge } from '../state/bridge';

/** Pointer travel in px beyond which a press was a drag (orbiting), not a click. */
const CLICK_SLOP = 5;

/** A click handler that selects whatever `resolve` names for the clicked object, and stops there. */
export function selectOnClick(resolve: (event: ThreeEvent<MouseEvent>) => EntityRef | null) {
	return (event: ThreeEvent<MouseEvent>) => {
		if (event.delta > CLICK_SLOP) return;
		const ref = resolve(event);
		if (!ref) return;
		event.stopPropagation();
		bridge().select(ref);
	};
}

/** Clicking bare floor clears the selection. */
export function clearOnClick(event: ThreeEvent<MouseEvent>): void {
	if (event.delta > CLICK_SLOP) return;
	event.stopPropagation();
	bridge().select(null);
}
