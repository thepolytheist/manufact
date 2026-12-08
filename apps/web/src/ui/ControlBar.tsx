import { matchingPreset, SCENARIO_PRESETS, type Scenario, scenarioPreset } from '@manufact/protocol';
import { presetGroups } from '../facilities/presets';
import { bridge } from '../state/bridge';
import { simTarget } from '../state/socket';
import { type CameraMode, useApp } from '../state/store';
import { formatClock, formatSpeed, lagging } from './format';
import { scenarioSearch } from './scenario';

export const SPEEDS = [0.5, 1, 2, 5, 10, 25, 50, 100] as const;

const CAMERAS: { mode: CameraMode; label: string }[] = [
	{ mode: 'orbit', label: 'Orbit' },
	{ mode: 'top', label: 'Top' },
	{ mode: 'follow', label: 'Follow' }
];

/**
 * Loads a built-in scenario at the speed running now. The URL changes to match once the worker
 * confirms the load (see App), so a reload or a shared link gives the run on screen, and a
 * refused load leaves the URL alone.
 */
export function loadPreset(id: string): void {
	const preset = scenarioPreset(id);
	if (!preset) return;
	const { clock, ready } = useApp.getState();
	useApp.setState({ notice: null });
	bridge().send({ type: 'load', scenario: { ...preset.scenario, speed: ready ? clock.speed : preset.scenario.speed } });
}

/** The page URL for a scenario, keeping the test hook if it is on. */
export function urlFor(scenario: Scenario): string {
	const params = new URLSearchParams(scenarioSearch(scenario));
	const here = new URLSearchParams(window.location.search);
	if (here.get('e2e') === '1') params.set('e2e', '1');
	// The engine stays as chosen: a reload keeps running in the sidecar.
	const sim = simTarget(window.location.search).url;
	if (sim) params.set('sim', sim);
	const query = params.toString();
	return `${window.location.pathname}${query === '' ? '' : `?${query}`}`;
}

/** Play, step, speed, the sim clock, headline figures, camera and preset. Every control sends a command. */
export function ControlBar() {
	const clock = useApp((s) => s.clock);
	const ready = useApp((s) => s.ready);
	const metrics = useApp((s) => s.metrics);
	const open = useApp((s) => s.counts.pending + s.counts.allocated + s.counts.picking + s.counts.packing);
	const camera = useApp((s) => s.camera);
	const selection = useApp((s) => s.selection);
	const overlays = useApp((s) => s.overlays);
	const sidecar = useApp((s) => s.sidecar);
	const stopped = useApp((s) => s.stopped);
	const scenario = useApp((s) => s.scenario);
	const settingsOpen = useApp((s) => s.settingsOpen);
	const metricsOpen = useApp((s) => s.metricsOpen);
	if (!ready || !scenario) {
		if (!stopped) return <div className="topbar">Loading…</div>;
		return (
			<div className="topbar" role="toolbar" aria-label="Simulation controls">
				The simulation could not start. Try a built-in scenario:
				{SCENARIO_PRESETS.map((p) => (
					<button key={p.id} type="button" onClick={() => loadPreset(p.id)}>
						{p.scenario.name}
					</button>
				))}
			</div>
		);
	}
	const tickMs = ready.tickMs;
	const matched = matchingPreset(scenario);
	const send = (command: Parameters<ReturnType<typeof bridge>['send']>[0]) => bridge().send(command);
	return (
		<div className="topbar" role="toolbar" aria-label="Simulation controls">
			<strong className="brand">Manufact</strong>
			{stopped ? (
				<button type="button" onClick={() => bridge().send({ type: 'load', scenario })} title="The run stopped on an error: start it again">
					↻ Restart
				</button>
			) : (
				<button
					type="button"
					onClick={() => send({ type: clock.paused ? 'resume' : 'pause' })}
					aria-label={clock.paused ? 'Play' : 'Pause'}
				>
					{clock.paused ? '▶ Play' : '❚❚ Pause'}
				</button>
			)}
			<button type="button" disabled={stopped || !clock.paused} onClick={() => send({ type: 'step', ticks: 1 })} title="One tick">
				+1 tick
			</button>
			<button
				type="button"
				disabled={stopped || !clock.paused}
				onClick={() => send({ type: 'step', ticks: Math.round(1000 / tickMs) })}
				title="One second"
			>
				+1 s
			</button>
			<label>
				Speed{' '}
				<select value={clock.speed} disabled={stopped} onChange={(e) => send({ type: 'setSpeed', speed: Number(e.target.value) })}>
					{(SPEEDS.includes(clock.speed as (typeof SPEEDS)[number]) ? SPEEDS : [...SPEEDS, clock.speed].sort((a, b) => a - b)).map((s) => (
						<option key={s} value={s}>
							{formatSpeed(s)}
						</option>
					))}
				</select>
			</label>
			<span className="clock" data-testid="clock">
				{formatClock(clock.tick, tickMs)}
			</span>
			{sidecar && (
				<span className="engine" data-testid="engine" title={`The simulation runs in the sidecar at ${sidecar}`}>
					sidecar
				</span>
			)}
			{!clock.paused && lagging(clock.speed, clock.actualSpeed) && clock.actualSpeed > 0 && (
				<span className="lag" title="The floor is too busy to run at the speed asked for">
					running at {formatSpeed(clock.actualSpeed)}
				</span>
			)}
			<span className="figures">
				{metrics?.planning ? (
					<>
						<span title="Plan calls that found a path, over the run">{(metrics.planning.successRate * 100).toFixed(1)}% plans found</span>
						<span title="Share of robot time spent waiting after a failed plan">
							{Math.round(metrics.planning.waitingShare * 100)}% waiting
						</span>
						<span title="Charger-to-charger trips finished">{metrics.planning.totals.trips} trips</span>
					</>
				) : metrics ? (
					<>
						<span title="Orders shipped per hour, over the last hour">{metrics.ordersPerHour} orders/h</span>
						<span title="Lines picked per hour, over the last hour">{metrics.linesPerHour} lines/h</span>
						<span title="Orders shipped so far">{metrics.ordersShipped} shipped</span>
						<span title="Orders not yet shipped">{open} open</span>
					</>
				) : null}
			</span>
			<fieldset className="group">
				<legend className="sr-only">Camera</legend>
				{CAMERAS.map(({ mode, label }) => (
					<button
						key={mode}
						type="button"
						aria-pressed={camera === mode}
						className={camera === mode ? 'on' : ''}
						disabled={mode === 'follow' && selection?.kind !== 'robot'}
						title={mode === 'follow' && selection?.kind !== 'robot' ? 'Select a robot to follow it' : undefined}
						onClick={() => useApp.setState({ camera: mode })}
					>
						{label}
					</button>
				))}
			</fieldset>
			<fieldset className="group">
				<legend className="sr-only">Overlays</legend>
				<button
					type="button"
					aria-pressed={overlays.paths}
					className={overlays.paths ? 'on' : ''}
					title="Each robot's planned path"
					onClick={() => bridge().setOverlays({ ...overlays, paths: !overlays.paths })}
				>
					Paths
				</button>
				<button
					type="button"
					aria-pressed={overlays.heat}
					className={overlays.heat ? 'on' : ''}
					title="Reservation holds per cell over the next 30 sim-seconds"
					onClick={() => bridge().setOverlays({ ...overlays, heat: !overlays.heat })}
				>
					Heat
				</button>
			</fieldset>
			<label>
				Scenario{' '}
				<select value={matched?.id ?? ''} onChange={(e) => loadPreset(e.target.value)}>
					{!matched && <option value="">{scenario.name ? `${scenario.name} (changed)` : 'Custom'}</option>}
					{presetGroups(SCENARIO_PRESETS).map((g) => (
						<optgroup key={g.kind} label={g.label}>
							{g.presets.map((p) => (
								<option key={p.id} value={p.id} title={p.description}>
									{p.scenario.name}
								</option>
							))}
						</optgroup>
					))}
				</select>
			</label>
			<button
				type="button"
				aria-pressed={metricsOpen}
				className={metricsOpen ? 'on' : ''}
				onClick={() => useApp.setState({ metricsOpen: !metricsOpen })}
			>
				Metrics
			</button>
			<button
				type="button"
				aria-pressed={settingsOpen}
				className={settingsOpen ? 'on' : ''}
				onClick={() => useApp.setState({ settingsOpen: !settingsOpen })}
			>
				Settings
			</button>
		</div>
	);
}
