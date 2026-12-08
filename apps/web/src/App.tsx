import { Canvas } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import { CameraRig } from './scene/CameraRig';
import { CAMERA_FOV } from './scene/framing';
import { Scene } from './scene/Scene';
import { type Bridge, startBridge } from './state/bridge';
import { availableSidecar, REMEMBERED_SIDECAR, simTarget } from './state/socket';
import { useApp } from './state/store';
import { ControlBar, urlFor } from './ui/ControlBar';
import { Dashboard } from './ui/Dashboard';
import { FaultsPanel } from './ui/FaultsPanel';
import { Inspector } from './ui/Inspector';
import { Messages } from './ui/Messages';
import { OrderDetail } from './ui/OrderDetail';
import { OrdersPanel } from './ui/OrdersPanel';
import { SettingsPanel } from './ui/SettingsPanel';
import { parseScenario } from './ui/scenario';
import { Timeline } from './ui/Timeline';

export function App() {
	const [bridge, setBridge] = useState<Bridge | null>(null);
	useEffect(() => {
		const target = simTarget(window.location.search);
		const b = startBridge(target.url);
		setBridge(b);
		const { scenario, notices } = parseScenario(window.location.search);
		if (target.problem) notices.unshift(target.problem);
		if (target.url) remember(target.url);
		useApp.setState({
			notice: notices.join(' ') || null,
			sidecar: target.url,
			sidecarAvailable: availableSidecar(window.location.search, window.__MANUFACT__, recall())
		});
		b.send({ type: 'load', scenario });
		return () => b.dispose();
	}, []);
	const ready = useApp((s) => s.ready);
	const scenario = useApp((s) => s.scenario);
	// The URL follows the run the worker accepted, and the changes applied to it since, so a reload
	// or a shared link reproduces what is on screen.
	useEffect(() => {
		if (scenario) window.history.replaceState(null, '', urlFor(scenario));
	}, [scenario]);
	return (
		<div className="app">
			<ControlBar />
			<Timeline />
			<div className="stage">
				<Canvas camera={{ fov: CAMERA_FOV, near: 0.1, far: 2000, position: [30, 35, 40] }} onPointerMissed={() => bridge?.select(null)}>
					<color attach="background" args={['#0f1115']} />
					{ready && bridge && <Scene ready={ready} bridge={bridge} />}
					<CameraRig layout={ready?.world.layout ?? null} bridge={bridge} />
				</Canvas>
				<Messages />
				{/* A congestion demo floor has no orders. */}
				{ready?.world.facility !== 'congestion' && <OrdersPanel />}
				<FaultsPanel />
				<Dashboard />
				<SettingsPanel />
				<Inspector order={(view) => <OrderDetail view={view} tickMs={ready?.tickMs ?? 100} />} />
			</div>
		</div>
	);
}

/** The sidecar this tab last used, kept for the reload that switches to the worker (storage may be off). */
function remember(url: string): void {
	try {
		sessionStorage.setItem(REMEMBERED_SIDECAR, url);
	} catch {
		// No storage: switching back then needs the address again.
	}
}

function recall(): string | null {
	try {
		return sessionStorage.getItem(REMEMBERED_SIDECAR);
	} catch {
		return null;
	}
}
