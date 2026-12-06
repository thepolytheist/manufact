import type { Layout } from '@manufact/layouts';
import { F, ROBOT_STRIDE } from '@manufact/protocol';
import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { type ComponentRef, useEffect, useRef } from 'react';
import { type PerspectiveCamera, Vector3 } from 'three';
import type { Bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { sceneConfig } from './framing';
import { blendFactor, blendRobot, findRobot, topDownHeight, worldX, worldZ } from './layout3d';

/** How quickly the follow camera closes on its robot, per second. */
const FOLLOW_RATE = 6;

/**
 * Orbit controls plus three camera modes. Orbit frames the whole floor at an angle when a floor
 * loads or the mode is picked; top looks straight down and only pans and zooms; follow keeps the
 * selected robot centred, easing towards its blended pose, while the user can still orbit around it.
 */
export function CameraRig({ layout, bridge }: { layout: Layout | null; bridge: Bridge | null }) {
	const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
	const camera = useThree((s) => s.camera) as PerspectiveCamera;
	const size = useThree((s) => s.size);
	const mode = useApp((s) => s.camera);
	const selection = useApp((s) => s.selection);
	const target = useRef(new Vector3());

	// biome-ignore lint/correctness/useExhaustiveDependencies: frame once per floor or mode, not on every resize
	useEffect(() => {
		if (!layout) return;
		const aspect = size.width / Math.max(size.height, 1);
		if (mode === 'orbit') camera.position.set(...sceneConfig(layout, aspect, camera.fov).camera);
		else if (mode === 'top') camera.position.set(0, topDownHeight(layout, aspect, camera.fov), 0.001);
		if (mode !== 'follow') controls.current?.target.set(0, 0, 0);
		controls.current?.update();
	}, [layout, mode, camera]);

	useFrame((_, delta) => {
		const c = controls.current;
		if (mode !== 'follow' || !c || !layout || !bridge || selection?.kind !== 'robot') return;
		const { prev, curr } = bridge.frames;
		if (!curr) return;
		const i = findRobot(curr.robots, selection.id);
		if (i < 0 || curr.robots[i * ROBOT_STRIDE + F.id] !== selection.id) return;
		const pose = blendRobot(prev?.robots ?? null, curr.robots, i, prev ? blendFactor(prev.at, curr.at, performance.now()) : 1);
		target.current.set(worldX(layout, pose.x), 0, worldZ(layout, pose.z)).sub(c.target);
		target.current.multiplyScalar(Math.min(1, delta * FOLLOW_RATE));
		c.target.add(target.current);
		camera.position.add(target.current);
		c.update();
	});

	return <OrbitControls ref={controls} makeDefault enableRotate={mode !== 'top'} maxPolarAngle={Math.PI / 2.1} />;
}
