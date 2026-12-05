import { gridSize } from '@manufact/layouts';
import { ENGINE_VERSION } from '@manufact/sim-core';
import { Grid, OrbitControls } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { sceneConfig } from './scene';

const config = sceneConfig(gridSize('small'));

/** Placeholder scene: an empty warehouse floor. Robots and pods arrive in M4. */
export function App() {
	const { floor, cellSize, camera } = config;
	return (
		<>
			<Canvas camera={{ position: camera, fov: 50 }} shadows>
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
				<p>Warehouse emulator · sim-core {ENGINE_VERSION}</p>
			</div>
		</>
	);
}
