import type { Layout } from '@manufact/layouts';
import { type Command, F, ROBOT_STRIDE } from '@manufact/protocol';
import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { Vector3 } from 'three';
import type { Bridge } from '../state/bridge';
import { DIMENSIONS, findRobot, worldX, worldZ } from './layout3d';

/** What end-to-end tests can ask the page, with `?e2e=1`. */
export interface E2EApi {
	/** Where robot `id` is on screen, in page pixels, or null if it isn't in the last frame or is off screen. */
	screenPosOf(id: number): { x: number; y: number } | null;
	/** Robot ids in the last frame. */
	robotIds(): number[];
	/** Sends a command to the sim worker, as a control would (inject a fault without clicking through, say). */
	send(command: Command): void;
}

declare global {
	interface Window {
		__manufact?: E2EApi | undefined;
	}
}

/**
 * Exposes `window.__manufact` so a test can click a robot through the real raycast: it projects
 * the robot's current position with the live camera. Mounted only when the URL has `e2e=1`.
 */
export function E2EHook({ layout, bridge }: { layout: Layout; bridge: Bridge }) {
	const camera = useThree((s) => s.camera);
	const gl = useThree((s) => s.gl);
	useEffect(() => {
		const v = new Vector3();
		window.__manufact = {
			screenPosOf(id) {
				const robots = bridge.frames.curr?.robots;
				const i = robots ? findRobot(robots, id) : -1;
				if (!robots || i < 0) return null;
				const o = i * ROBOT_STRIDE;
				v.set(worldX(layout, robots[o + F.x] as number), DIMENSIONS.robot.height / 2, worldZ(layout, robots[o + F.z] as number)).project(
					camera
				);
				if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1 || v.z > 1) return null;
				const rect = gl.domElement.getBoundingClientRect();
				return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
			},
			robotIds() {
				const robots = bridge.frames.curr?.robots;
				if (!robots) return [];
				const ids: number[] = [];
				for (let o = 0; o < robots.length; o += ROBOT_STRIDE) ids.push(robots[o + F.id] as number);
				return ids;
			},
			send(command) {
				bridge.send(command);
			}
		};
		return () => {
			window.__manufact = undefined;
		};
	}, [layout, bridge, camera, gl]);
	return null;
}
