import type { FaultView } from '@manufact/protocol';
import { FAULT_CATALOG } from '@manufact/sim-core';
import { useMemo, useState } from 'react';
import { bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { faultAge, panelFaults, phaseText } from './faults';
import { formatDuration } from './format';

function FaultRow({ fault, now, tickMs }: { fault: FaultView; now: number; tickMs: number }) {
	const { target } = fault;
	return (
		<li className={fault.phase === 'resolved' ? 'done' : ''}>
			<button type="button" className="fault-row" title="Select what it hit" onClick={() => bridge().select(target)}>
				<span>{FAULT_CATALOG[fault.type].label}</span>
				<span>
					{target.kind} {target.id}
				</span>
				<span className="muted">{phaseText(fault)}</span>
				<span className="muted">{formatDuration(faultAge(fault, now), tickMs)}</span>
			</button>
		</li>
	);
}

/**
 * Faults in the run: those in effect, oldest first, then the ones resolved most recently, with
 * the mean repair time. Clicking a row selects what the fault hit.
 */
export function FaultsPanel() {
	const faults = useApp((s) => s.faults);
	const metrics = useApp((s) => s.metrics);
	const now = useApp((s) => s.clock.tick);
	const tickMs = useApp((s) => s.ready?.tickMs ?? 100);
	const [open, setOpen] = useState(true);
	const { active, resolved } = useMemo(() => panelFaults(faults), [faults]);
	const mttr = metrics?.faultMttrMinutes;
	if (!open) {
		return (
			<button type="button" className="faults-tab" onClick={() => setOpen(true)}>
				Faults · {active.length}
			</button>
		);
	}
	return (
		<section className="faults" aria-label="Faults" data-testid="faults-panel">
			<header>
				<h2>Faults</h2>
				<span className="muted">
					{active.length} active · MTTR {mttr === null || mttr === undefined ? '—' : `${mttr} min`}
				</span>
				<button type="button" aria-label="Hide faults" onClick={() => setOpen(false)}>
					–
				</button>
			</header>
			{active.length === 0 && resolved.length === 0 ? (
				<p className="muted">None yet. Select a robot, pod or station to inject one.</p>
			) : (
				<ul>
					{active.map((f) => (
						<FaultRow key={f.id} fault={f} now={now} tickMs={tickMs} />
					))}
					{resolved.map((f) => (
						<FaultRow key={f.id} fault={f} now={now} tickMs={tickMs} />
					))}
				</ul>
			)}
		</section>
	);
}
