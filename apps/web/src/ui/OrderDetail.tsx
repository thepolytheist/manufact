import type { EntityView } from '@manufact/protocol';
import { formatClock } from './format';
import { EntityLink } from './Inspector';

type OrderEntity = Extract<EntityView, { entity: 'order' }>;

const time = (tick: number | null, tickMs: number) => (tick === null ? '—' : formatClock(tick, tickMs));

/** An order in the inspector: its progress, lines with the pods booked for them, and who is serving it. */
export function OrderDetail({ view, tickMs }: { view: OrderEntity; tickMs: number }) {
	const o = view.order;
	const late = o.cutoffTick !== null && (o.shippedTick ?? Number.POSITIVE_INFINITY) > o.cutoffTick && o.status === 'shipped';
	return (
		<>
			<dl>
				<dt>Status</dt>
				<dd>
					<span className={`status chip-${o.status}`}>{o.status}</span>
					{o.priority > 0 && ' · express'}
				</dd>
				<dt>Created</dt>
				<dd>{time(o.createdTick, tickMs)}</dd>
				<dt>Released</dt>
				<dd>{time(o.releasedTick, tickMs)}</dd>
				<dt>Cutoff</dt>
				<dd>{time(o.cutoffTick, tickMs)}</dd>
				<dt>Shipped</dt>
				<dd>
					{time(o.shippedTick, tickMs)}
					{late && ' (late)'}
				</dd>
				<dt>Station</dt>
				<dd>{o.stationId === null ? '—' : <EntityLink entity={{ kind: 'station', id: o.stationId }} />}</dd>
				<dt>Tote</dt>
				<dd>{view.toteId ?? '—'}</dd>
				{view.robots.length > 0 && (
					<>
						<dt>Robots</dt>
						<dd>
							{view.robots.map((id) => (
								<EntityLink key={id} entity={{ kind: 'robot', id }} />
							))}
						</dd>
					</>
				)}
				{view.pods.length > 0 && (
					<>
						<dt>Pods</dt>
						<dd>
							{view.pods.map((id) => (
								<EntityLink key={id} entity={{ kind: 'pod', id }} />
							))}
						</dd>
					</>
				)}
			</dl>
			<h3>Lines</h3>
			<table>
				<thead>
					<tr>
						<th>SKU</th>
						<th>Picked</th>
						<th>From pods</th>
					</tr>
				</thead>
				<tbody>
					{view.lines.map((line, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: an order's lines never reorder
						<tr key={i}>
							<td>{line.sku}</td>
							<td>
								{line.picked}/{line.qty}
							</td>
							<td>
								{line.allocs.length === 0
									? '—'
									: line.allocs.map((a) => (
											<EntityLink key={a.inventoryId} entity={{ kind: 'pod', id: a.podId }}>
												{a.podId}×{a.qty}
											</EntityLink>
										))}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</>
	);
}
