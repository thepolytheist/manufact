import type { Layout } from '@manufact/layouts';
import { OrbitControls } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { type ComponentRef, useEffect, useRef } from 'react';
import { sceneConfig } from './framing';

/** Orbit controls, with the camera framed on the whole floor whenever a new one loads. */
export function CameraRig({ layout }: { layout: Layout | null }) {
	const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
	const camera = useThree((s) => s.camera);
	const size = useThree((s) => s.size);

	// biome-ignore lint/correctness/useExhaustiveDependencies: frame once per floor, not on every resize
	useEffect(() => {
		if (!layout) return;
		const { camera: position } = sceneConfig(layout, size.width / Math.max(size.height, 1));
		camera.position.set(...position);
		controls.current?.target.set(0, 0, 0);
		controls.current?.update();
	}, [layout, camera]);

	return <OrbitControls ref={controls} makeDefault maxPolarAngle={Math.PI / 2.1} />;
}
