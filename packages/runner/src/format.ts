/** Sim-time formatting shared by the runner's notices and the page's panels. */

const pad = (n: number) => String(n).padStart(2, '0');

/** Sim time as `Day d · hh:mm:ss`, from day 1. */
export function formatClock(tick: number, tickMs: number): string {
	const total = Math.floor((Math.floor(tick) * tickMs) / 1000);
	const day = Math.floor(total / 86_400) + 1;
	const s = total % 86_400;
	return `Day ${day} · ${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
