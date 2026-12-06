import type { EntityView, TaskView } from '@manufact/protocol';
import type { Cell, EntityRef } from '@manufact/sim-core';
import type { ReactNode } from 'react';
import { bridge } from '../state/bridge';
import { useApp } from '../state/store';
import { formatDuration } from './format';
import { timelineRows } from './timeline';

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

/** The fields for one entity view; orders have their own detail component. */
function Fields({ view, tick, tickMs, order }: { view: EntityView; tick: number; tickMs: number; order: ReactNode }) {
	switch (view.entity) {
		case 'robot':
			return (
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
			);
		case 'pod': {
			const stocked = view.bins.filter((b) => b.skuId !== null);
			return (
				<>
					<dl>
						<Field label="Home">{at(view.home)}</Field>
						<Field label="Where">
							{view.carriedBy === null ? (
								at(view.cell)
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
				</>
			);
		}
		case 'station':
			return (
				<dl>
					<Field label="Kind">
						{view.kind}
						{view.picker ? ` · ${view.picker} picker` : ''}
					</Field>
					<Field label="Cell">{at(view.cell)}</Field>
					<Field label={view.kind === 'pick' ? 'Open orders' : 'Totes'}>{view.view.openOrders}</Field>
					{view.view.podId !== null && (
						<Field label="Working on">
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
	}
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
	const camera = useApp((s) => s.camera);
	if (!selection) return null;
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
				<Fields view={view} tick={tick} tickMs={tickMs} order={view.entity === 'order' ? order?.(view) : null} />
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
