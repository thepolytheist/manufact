import { gridSize } from '@manufact/layouts';
import type { Scenario } from '@manufact/protocol';
import { ENGINE_VERSION } from '@manufact/sim-core';
import { Grid, OrbitControls } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import { sceneConfig } from './scene';
import { startBridge } from './state/bridge';
import { useApp } from './state/store';

const SCENARIO: Scenario = { preset: 'small', seed: 42, settings: {}, speed: 1 };

const grid = gridSize('small');

/** Placeholder scene: an empty warehouse floor, with the sim running in its worker. */
export function App() {
	useEffect(() => {
		const bridge = startBridge();
		bridge.send({ type: 'load', scenario: SCENARIO });
		return () => bridge.dispose();
	}, []);
	const tick = useApp((s) => Math.floor(s.clock.tick));
	// Framed once for the viewport at load; users can orbit and zoom from there.
	const [{ floor, cellSize, camera, fov }] = useState(() => sceneConfig(grid, window.innerWidth / Math.max(window.innerHeight, 1)));
	return (
		<>
			<Canvas camera={{ position: camera, fov }} shadows>
				<color attach="background" args={['#0f1115']} />
				<ambientLight intensity={0.5} />
				<directionalLight position={[20, 30, 10]} intensity={1.2} castShadow />
				<mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
					<planeGeometry args={[floor.x, floor.z]} />
					<meshStandardMaterial color="#2a2e36" />
				</mesh>
				<Grid
					args={[floor.x, floor.z]}
					position={[0, 0.01, 0]}
					cellSize={cellSize}
					sectionSize={cellSize * 4}
					cellColor="#3c4250"
					sectionColor="#5a6275"
					fadeDistance={200}
				/>
				<OrbitControls makeDefault target={[0, 0, 0]} maxPolarAngle={Math.PI / 2.1} />
			</Canvas>
			<div className="overlay">
				<h1>Manufact</h1>
				<p>
					Warehouse emulator · sim-core {ENGINE_VERSION} · tick {tick}
				</p>
			</div>
		</>
	);
}
