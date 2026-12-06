/**
 * Charging. The policy half runs early in the tick: robots below `chargeThreshold` get a charge
 * task once their work allows, and waiting charge tasks get free chargers. The energy half runs
 * last: docked robots charge until `chargeTarget`, then leave.
 *
 * A robot carrying a pod finishes its trip first. One still on its way to a pod finishes too,
 * unless its battery is below half the threshold: then it hands the trip back and charges.
 */

import type { Charger, Robot } from '../model';
import { manhattan } from '../nav/graph';
import { assignNew, at, completeTask, emit, releaseTask, robotRef, type SystemContext, taskOf } from './context';

export function chargingPolicy(ctx: SystemContext): void {
	const { world, settings } = ctx.state;
	const robots = Object.values(world.robot.rows);
	const chargers = Object.values(world.charger.rows);
	const docked = (r: Robot) => chargers.some((c) => c.robotId === r.id);

	for (const robot of robots) {
		if (robot.state === 'faulted' || robot.battery >= settings.chargeThreshold || docked(robot)) continue;
		const task = taskOf(ctx, robot);
		if (task?.kind === 'charge') continue;
		if (task) {
			// Only between moves, and never with a pod on board.
			if (robot.plan !== null || robot.busyUntil !== null) continue;
			const giveUp =
				task.kind === 'park' || task.kind === 'yield' || (task.phase === 'toPod' && robot.battery < settings.chargeThreshold / 2);
			if (!giveUp) continue;
			releaseTask(ctx, robot, task, 'low battery');
		}
		assignNew(ctx, robot, 'charge', { phase: 'awaitCharger' });
	}

	// Free chargers go to waiting robots, lowest battery first.
	const waiting = Object.values(world.task.rows)
		.filter((t) => t.kind === 'charge' && t.chargerId === null && t.robotId !== null)
		.map((t) => ({ task: t, robot: world.robot.rows[t.robotId as number] as Robot }))
		.sort((a, b) => a.robot.battery - b.robot.battery || a.robot.id - b.robot.id);
	const claimed = new Set(Object.values(world.task.rows).map((t) => t.chargerId));
	const free = chargers.filter((c) => c.robotId === null && !claimed.has(c.id));
	// A charger another robot still rests on (one that has just finished charging) frees up once
	// allocation sends that robot to park. The robot resting there may take it straight away.
	const sitter = (c: Charger) => robots.find((r) => r.plan === null && at(r.cell, c.cell));
	for (const { task, robot } of waiting) {
		let best = -1;
		for (let i = 0; i < free.length; i++) {
			const c = free[i] as Charger;
			const on = sitter(c);
			if (on && on.id !== robot.id) continue;
			if (best < 0 || manhattan(c.cell, robot.cell) < manhattan((free[best] as Charger).cell, robot.cell)) best = i;
		}
		if (best < 0) continue;
		const [charger] = free.splice(best, 1) as [Charger];
		task.chargerId = charger.id;
		task.spot = null;
		task.phase = 'toCharger';
	}
}

export function chargeEnergy(ctx: SystemContext): void {
	const { world, settings, clock } = ctx.state;
	const gain = (settings.chargePerHour * clock.tickMs) / 3_600_000;
	for (const charger of Object.values(world.charger.rows)) {
		if (charger.robotId === null) continue;
		const robot = world.robot.rows[charger.robotId];
		if (!robot || robot.plan !== null || !at(robot.cell, charger.cell) || robot.state === 'faulted') continue;
		robot.battery = Math.min(1, robot.battery + gain);
		robot.state = 'charging';
		if (robot.battery < settings.chargeTarget) continue;
		charger.robotId = null;
		emit(ctx, 'ChargingFinished', [robotRef(robot), { kind: 'charger', id: charger.id }], { battery: robot.battery });
		const task = taskOf(ctx, robot);
		if (task?.kind === 'charge') completeTask(ctx, robot, task);
		else robot.state = 'idle';
	}
}
