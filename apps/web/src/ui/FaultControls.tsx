import type { FaultFields, FaultView } from '@manufact/protocol';
import { type EntityRef, FAULT_CATALOG, type FaultType } from '@manufact/sim-core';
import { useState } from 'react';
import { bridge } from '../state/bridge';
import { phaseText } from './faults';

const label = (type: FaultType) => FAULT_CATALOG[type].label;

/** Ends a fault now, as if its repair had just finished. */
export function ResolveButton({ fault }: { fault: FaultView }) {
	if (fault.phase === 'resolved') return null;
	return (
		<button type="button" onClick={() => bridge().send({ type: 'resolveFault', faultId: fault.id })}>
			Resolve now
		</button>
	);
}

/**
 * An entity's open faults, each with a link and "Resolve now", and a menu to inject another.
 * Fault types that can't hit the entity now are listed but disabled, with the reason as a tooltip.
 */
export function FaultControls({ target, fields }: { target: EntityRef; fields: FaultFields }) {
	const firstOk = fields.inject.find((o) => o.problem === null)?.fault ?? null;
	const [chosen, setChosen] = useState<FaultType | null>(null);
	const pick = fields.inject.find((o) => o.fault === chosen && o.problem === null)?.fault ?? firstOk;
	const why = fields.inject.find((o) => o.fault === chosen)?.problem ?? null;
	return (
		<section className="fault-controls">
			<h3>Faults</h3>
			{fields.faults.length === 0 ? (
				<p className="muted">None.</p>
			) : (
				<ul className="fault-list">
					{fields.faults.map((f) => (
						<li key={f.id}>
							<button type="button" className="link" onClick={() => bridge().select({ kind: 'fault', id: f.id })}>
								{label(f.type)}
							</button>
							<span className="muted">{phaseText(f)}</span>
							<ResolveButton fault={f} />
						</li>
					))}
				</ul>
			)}
			<div className="inject">
				<select
					aria-label="Fault to inject"
					value={pick ?? chosen ?? fields.inject[0]?.fault ?? ''}
					onChange={(e) => setChosen(e.target.value as FaultType)}
				>
					{fields.inject.map((o) => (
						<option key={o.fault} value={o.fault} disabled={o.problem !== null} title={o.problem ?? FAULT_CATALOG[o.fault].description}>
							{label(o.fault)}
							{o.problem ? ' (unavailable)' : ''}
						</option>
					))}
				</select>
				<button
					type="button"
					disabled={pick === null}
					title={pick === null ? (why ?? 'Nothing can be injected here now') : FAULT_CATALOG[pick].description}
					onClick={() => pick && bridge().send({ type: 'injectFault', fault: pick, target })}
				>
					Inject
				</button>
			</div>
		</section>
	);
}
