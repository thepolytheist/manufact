import type { EntityView, FaultView, TaskView } from '@manufact/protocol';
import { type Cell, type EntityRef, FAULT_CATALOG } from '@manufact/sim-core';
import type { ReactNode } from 'react';
import { bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { timelineRows } from './events';
import { FaultControls, ResolveButton } from './FaultControls';
import { phaseText } from './faults';
import { formatClock, formatDuration } from './format';

/** A button that selects another entity. */
export function EntityLink({ entity, children }: { entity: EntityRef; children?: ReactNode }) {
	return (
		<button type="button" className="link" onClick={() => bridge().select(entity)}>
			{children ?? `${entity.kind} ${entity.id}`}
		</button>
	);
}

const at = (c: Cell) => `(${c.x}, ${c.z})`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<>
			<dt>{label}</dt>
			<dd>{children}</dd>
		</>
	);
}

function TaskFields({ task }: { task: TaskView }) {
	return (
		<>
			<Field label="Task">
				{task.kind} #{task.id} · {task.phase}
			</Field>
			{task.podId !== null && (
				<Field label="Pod">
					<EntityLink entity={{ kind: 'pod', id: task.podId }} />
				</Field>
			)}
			{task.stationId !== null && (
				<Field label="Station">
					<EntityLink entity={{ kind: 'station', id: task.stationId }} />
				</Field>
			)}
			{task.chargerId !== null && (
				<Field label="Charger">
					<EntityLink entity={{ kind: 'charger', id: task.chargerId }} />
				</Field>
			)}
			{task.picks > 0 && (
				<Field label="Picks">
					{task.picksDone} of {task.picks} done
				</Field>
			)}
		</>
	);
}

const HEADINGS = ['north', 'east', 'south', 'west'];

/** Station kinds as people say them; the rest read as they are (pick, pack, ship). */
const STATION_LABELS: Partial<Record<string, string>> = {
	exception: 'problem-solve desk',
	inbound: 'inbound dock',
	outbound: 'outbound dock',
	depal: 'depalletizer',
	pal: 'palletizer',
	conveyor: 'conveyor and case buffer'
};

/** Stations faults can be injected into from the inspector: pick stations, and a pallet floor's machines. */
const FAULTY_STATIONS = new Set(['pick', 'depal', 'pal', 'conveyor']);

/** The fields for one entity view; orders have their own detail component. */
function Fields({
	view,
	tick,
	tickMs,
	order,
	faults
}: {
	view: EntityView;
	tick: number;
	tickMs: number;
	order: ReactNode;
	/** Whether the running facility takes faults (a congestion demo floor doesn't). */
	faults: boolean;
}) {
	switch (view.entity) {
		case 'robot':
			return (
				<>
					<dl>
						<Field label="State">{view.state}</Field>
						<Field label="Battery">
							<meter min={0} max={1} low={0.3} high={0.6} optimum={1} value={view.battery} /> {pct(view.battery)}
						</Field>
						<Field label="Cell">
							{at(view.cell)} facing {HEADINGS[view.heading]}
						</Field>
						{view.podId !== null && (
							<Field label="Carrying">
								<EntityLink entity={{ kind: 'pod', id: view.podId }} />
							</Field>
						)}
						{view.task ? <TaskFields task={view.task} /> : <Field label="Task">none</Field>}
						{view.goal && (
							<Field label="Heading to">
								{at(view.goal)} · {view.pathCells} cells, {formatDuration((view.arrivesTick ?? tick) - tick, tickMs)}
							</Field>
						)}
						<Field label="Driven">{Math.round(view.odometer)} m</Field>
					</dl>
					{faults && <FaultControls target={{ kind: 'robot', id: view.id }} fields={view} />}
				</>
			);
		case 'pod': {
			const stocked = view.bins.filter((b) => b.skuId !== null);
			return (
				<>
					<dl>
						<Field label="Home">{at(view.home)}</Field>
						<Field label="Where">
							{view.carriedBy === null ? (
								`${at(view.cell)}${view.faults.some((f) => f.type === 'droppedPod' && f.phase !== 'scheduled' && f.phase !== 'resolved') ? ' · on the floor' : ''}`
							) : (
								<EntityLink entity={{ kind: 'robot', id: view.carriedBy }}>on robot {view.carriedBy}</EntityLink>
							)}
						</Field>
						<Field label="Bins">
							{stocked.length} of {view.bins.length} stocked
						</Field>
					</dl>
					<table className="bins">
						<thead>
							<tr>
								<th>Face·bin</th>
								<th>SKU</th>
								<th>Qty</th>
								<th title="What the system believes, and units reserved for orders">Record</th>
							</tr>
						</thead>
						<tbody>
							{stocked.map((b) => (
								<tr key={`${b.face}-${b.bin}`} className={b.recordQty !== null && b.recordQty !== b.qty ? 'off' : ''}>
									<td>
										{b.face}·{b.bin}
									</td>
									<td>{b.sku}</td>
									<td>{b.qty}</td>
									<td>
										{b.recordQty ?? '—'}
										{b.reserved > 0 ? ` (${b.reserved} reserved)` : ''}
									</td>
								</tr>
							))}
						</tbody>
					</table>
					<FaultControls target={{ kind: 'pod', id: view.id }} fields={view} />
				</>
			);
		}
		case 'station':
			return (
				<>
					<dl>
						<Field label="Kind">
							{STATION_LABELS[view.kind] ?? view.kind}
							{view.picker ? ` · ${view.picker} picker` : ''}
						</Field>
						{view.down && <Field label="Status">out of service</Field>}
						<Field label="Cell">{at(view.cell)}</Field>
						{view.kind !== 'conveyor' && (
							<Field label={view.kind === 'pack' || view.kind === 'ship' || view.kind === 'exception' ? 'Totes' : 'Open orders'}>
								{view.view.openOrders}
							</Field>
						)}
						{view.view.podId !== null && (
							<Field label={view.kind === 'pick' ? 'Working on' : 'Pallet'}>
								<EntityLink entity={{ kind: 'pod', id: view.view.podId }} />
							</Field>
						)}
						{view.robots.length > 0 && (
							<Field label="Robots">
								{view.robots.map((id) => (
									<EntityLink key={id} entity={{ kind: 'robot', id }} />
								))}
							</Field>
						)}
						{view.orders.length > 0 && (
							<Field label="Orders">
								{view.orders.map((id) => (
									<EntityLink key={id} entity={{ kind: 'order', id }} />
								))}
							</Field>
						)}
					</dl>
					{view.kind === 'conveyor' && <BufferFields />}
					{FAULTY_STATIONS.has(view.kind) && <FaultControls target={{ kind: 'station', id: view.id }} fields={view} />}
				</>
			);
		case 'charger':
			return (
				<dl>
					<Field label="Cell">{at(view.cell)}</Field>
					<Field label="Docked">{view.robotId === null ? 'free' : <EntityLink entity={{ kind: 'robot', id: view.robotId }} />}</Field>
				</dl>
			);
		case 'order':
			return <>{order}</>;
		case 'trailer': {
			const t = view.trailer;
			return (
				<dl>
					<Field label="Kind">{t.kind} trailer</Field>
					<Field label="Dock">
						{t.dockId === null ? 'waiting in the yard' : <EntityLink entity={{ kind: 'station', id: t.dockId }} />}
					</Field>
					<Field label={t.kind === 'inbound' ? 'Pallets on board' : 'Pallets loaded'}>{t.pallets}</Field>
					{t.departTick !== null && <Field label="Leaves">{formatClock(t.departTick, tickMs).replace('Day 1 · ', '')}</Field>}
					{view.load.length > 0 && (
						<Field label="Load">
							{view.load.map((p, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: pallets on board, by position
								<span key={i} className="tag">
									{p.sku ?? `SKU ${p.skuId}`} × {p.cases}
								</span>
							))}
						</Field>
					)}
					{t.orders.length > 0 && (
						<Field label="Orders">
							{t.orders.map((id) => (
								<EntityLink key={id} entity={{ kind: 'order', id }} />
							))}
						</Field>
					)}
				</dl>
			);
		}
		case 'fault':
			return <FaultFieldsView fault={view.fault} tickMs={tickMs} />;
	}
}

/** The case buffer and conveyor, from the latest diff. */
function BufferFields() {
	const buffer = useApp((s) => s.pallet?.buffer);
	if (!buffer) return null;
	return (
		<dl>
			<Field label="Buffer">
				<meter min={0} max={buffer.capacity} value={buffer.cases} /> {buffer.cases} of {buffer.capacity} cases, {buffer.booked} booked
			</Field>
			<Field label="Conveyor">
				{buffer.conveyor} of {buffer.conveyorCapacity} cases{buffer.jammed ? ' · jammed' : ''}
			</Field>
		</dl>
	);
}

function FaultFieldsView({ fault, tickMs }: { fault: FaultView; tickMs: number }) {
	const spec = FAULT_CATALOG[fault.type];
	const when = (t: number | null) => (t === null ? '—' : formatClock(t, tickMs).replace('Day 1 · ', ''));
	return (
		<>
			<p>{spec.description}</p>
			<dl>
				<Field label="Fault">{spec.label}</Field>
				<Field label="On">
					<EntityLink entity={fault.target} />
				</Field>
				<Field label="Now">{phaseText(fault)}</Field>
				<Field label="Started by">{fault.source === 'system' ? 'the sim' : fault.source}</Field>
				<Field label="In effect">{when(fault.startTick)}</Field>
				<Field label="Noticed">{when(fault.detectedTick)}</Field>
				<Field label="Repair began">{when(fault.recoveringTick)}</Field>
				<Field label="Resolved">{when(fault.resolvedTick)}</Field>
				{fault.technicianId !== null && <Field label="Technician">{fault.technicianId}</Field>}
				{fault.orderId !== null && (
					<Field label="Order">
						<EntityLink entity={{ kind: 'order', id: fault.orderId }} />
					</Field>
				)}
				{fault.cell && <Field label="Where">{at(fault.cell)}</Field>}
			</dl>
			<ResolveButton fault={fault} />
		</>
	);
}

/**
 * The side panel for the selected entity: its live fields (refreshed by the worker about four
 * times a second) and its event timeline, newest first.
 */
export function Inspector({ order }: { order?: (view: Extract<EntityView, { entity: 'order' }>) => ReactNode }) {
	const selection = useApp((s) => s.selection);
	const inspect = useApp((s) => s.inspect);
	const tick = useApp((s) => s.clock.tick);
	const tickMs = useApp((s) => s.ready?.tickMs ?? 100);
	const faults = useApp((s) => s.ready?.world.facility !== 'congestion');
	const camera = useApp((s) => s.camera);
	const settingsOpen = useApp((s) => s.settingsOpen);
	if (!selection || settingsOpen) return null;
	const view = inspect?.view;
	return (
		<aside className="inspector" aria-label="Inspector" data-testid="inspector">
			<header>
				<h2>
					{selection.kind} {selection.id}
				</h2>
				{selection.kind === 'robot' && (
					<button
						type="button"
						className={camera === 'follow' ? 'on' : ''}
						onClick={() => useApp.setState({ camera: camera === 'follow' ? 'orbit' : 'follow' })}
					>
						Follow
					</button>
				)}
				<button type="button" aria-label="Close" onClick={() => bridge().select(null)}>
					×
				</button>
			</header>
			{!inspect ? (
				<p className="muted">Loading…</p>
			) : !view ? (
				<p className="muted">No longer exists.</p>
			) : (
				<Fields view={view} tick={tick} tickMs={tickMs} order={view.entity === 'order' ? order?.(view) : null} faults={faults} />
			)}
			{inspect && inspect.timeline.length > 0 && (
				<>
					<h3>Timeline</h3>
					<ol className="timeline">
						{timelineRows(inspect.timeline, selection, tickMs).map((row) => (
							<li key={row.seq}>
								<time>{row.time}</time> {row.text}
							</li>
						))}
					</ol>
				</>
			)}
		</aside>
	);
}
