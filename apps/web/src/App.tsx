import type { Scenario } from '@manufact/protocol';
import { ENGINE_VERSION } from '@manufact/sim-core';
import { Canvas } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import { CameraRig } from './scene/CameraRig';
import { CAMERA_FOV } from './scene/framing';
import { Scene } from './scene/Scene';
import { type Bridge, startBridge } from './state/bridge';
import { useApp } from './state/store';

const SCENARIO: Scenario = { preset: 'small', seed: 42, settings: {}, speed: 1 };

export function App() {
	const [bridge, setBridge] = useState<Bridge | null>(null);
	useEffect(() => {
		const b = startBridge();
		setBridge(b);
		b.send({ type: 'load', scenario: SCENARIO });
		return () => b.dispose();
	}, []);
	const ready = useApp((s) => s.ready);
	const tick = useApp((s) => Math.floor(s.clock.tick));
	return (
		<>
			<Canvas camera={{ fov: CAMERA_FOV, near: 0.1, far: 2000, position: [30, 35, 40] }}>
				<color attach="background" args={['#0f1115']} />
				{ready && bridge && <Scene ready={ready} bridge={bridge} />}
				<CameraRig layout={ready?.world.layout ?? null} />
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
