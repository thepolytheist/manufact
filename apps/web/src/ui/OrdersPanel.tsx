import { FACILITY_ORDER_STATUSES, scenarioFacility } from '@manufact/protocol';
import type { OrderStatus } from '@manufact/sim-core';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../state/bridge';
import { ORDER_STATUSES, useApp } from '../state/store';
import { formatClock } from './format';
import { activeStatuses, filterOrders, rowWindow } from './orders';

const ROW_HEIGHT = 26;
const time = (tick: number | null, tickMs: number) => (tick === null ? '—' : formatClock(tick, tickMs).replace('Day 1 · ', ''));

/**
 * Every order, newest first, filtered by status chips. Only the rows in view are rendered, so it
 * stays fast with thousands of orders. Clicking a row selects the order: the inspector shows its
 * detail and the scene rings its robots, pods and station.
 */
export function OrdersPanel() {
	const orders = useApp((s) => s.orders);
	const counts = useApp((s) => s.counts);
	const facility = useApp((s) => (s.scenario ? scenarioFacility(s.scenario) : 'toteG2P'));
	const total = ORDER_STATUSES.reduce((n, s) => n + counts[s], 0);
	const selection = useApp((s) => s.selection);
	const tickMs = useApp((s) => s.ready?.tickMs ?? 100);
	const [chosen, setStatuses] = useState<ReadonlySet<OrderStatus>>(new Set());
	const offered = FACILITY_ORDER_STATUSES[facility];
	const statuses = useMemo(() => activeStatuses(chosen, offered), [chosen, offered]);
	const [open, setOpen] = useState(true);
	const [scroll, setScroll] = useState({ top: 0, height: 400 });
	const list = useRef<HTMLDivElement>(null);
	// Hidden, the panel shows only a count: don't filter and sort every order on each update.
	const rows = useMemo(() => (open ? filterOrders(orders, statuses) : []), [open, orders, statuses]);
	const win = rowWindow(scroll.top, scroll.height, ROW_HEIGHT, rows.length);

	// Each time the list mounts (including on reopening), read its position and size; then follow
	// its size as the window or layout changes, so the row window always covers what is visible.
	useLayoutEffect(() => {
		const el = list.current;
		if (!open || !el) return;
		setScroll({ top: el.scrollTop, height: el.clientHeight });
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(() => setScroll({ top: el.scrollTop, height: el.clientHeight }));
		observer.observe(el);
		return () => observer.disconnect();
	}, [open]);

	const toggle = (status: OrderStatus) => {
		const next = new Set(statuses);
		if (next.has(status)) next.delete(status);
		else next.add(status);
		setStatuses(next);
	};

	if (!open) {
		return (
			<button type="button" className="orders-tab" onClick={() => setOpen(true)}>
				Orders ({orders.size})
			</button>
		);
	}
	return (
		<section className="orders" aria-label="Orders">
			<header>
				<h2>Orders</h2>
				<span className="muted">
					{rows.length} of {orders.size}
				</span>
				{total > orders.size && (
					<span className="muted" title="Older shipped orders are dropped from this list; the orders CSV has every order">
						· showing the newest {orders.size.toLocaleString('en')}
					</span>
				)}
				<button type="button" aria-label="Hide orders" onClick={() => setOpen(false)}>
					‹
				</button>
			</header>
			<fieldset className="chips">
				<legend className="sr-only">Filter by status</legend>
				<button
					type="button"
					aria-pressed={statuses.size === 0}
					className={statuses.size === 0 ? 'on' : ''}
					onClick={() => setStatuses(new Set())}
				>
					All
				</button>
				{offered.map((s) => (
					<button
						key={s}
						type="button"
						aria-pressed={statuses.has(s)}
						className={`chip-${s}${statuses.has(s) ? ' on' : ''}`}
						onClick={() => toggle(s)}
					>
						{s} <span className="count">{counts[s]}</span>
					</button>
				))}
			</fieldset>
			<div className="order-row head" aria-hidden="true">
				<span>#</span>
				<span>Status</span>
				<span title="Units picked of units ordered">Units</span>
				<span>Created</span>
				<span>Cutoff</span>
				<span>Stn</span>
			</div>
			<div
				className="order-list"
				onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
				ref={list}
			>
				<div style={{ height: win.totalHeight, position: 'relative' }}>
					<div style={{ transform: `translateY(${win.offsetTop}px)` }}>
						{rows.slice(win.start, win.end).map((o) => (
							<button
								key={o.id}
								type="button"
								aria-label={`Order ${o.id}, ${o.status}`}
								className={`order-row${selection?.kind === 'order' && selection.id === o.id ? ' selected' : ''}`}
								style={{ height: ROW_HEIGHT }}
								onClick={() => bridge().select({ kind: 'order', id: o.id })}
							>
								<span>
									{o.id}
									{o.priority > 0 ? ' ⚡' : ''}
								</span>
								<span className={`status chip-${o.status}`}>{o.status}</span>
								<span>
									{o.picked}/{o.units}
								</span>
								<span>{time(o.createdTick, tickMs)}</span>
								<span>{time(o.cutoffTick, tickMs)}</span>
								<span>{o.stationId ?? '—'}</span>
							</button>
						))}
					</div>
				</div>
			</div>
		</section>
	);
}
