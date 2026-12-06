/** Display formatting for panels. */

const pad = (n: number) => String(n).padStart(2, '0');

/** Sim time as `Day d · hh:mm:ss`, from day 1. */
export function formatClock(tick: number, tickMs: number): string {
	const total = Math.floor((Math.floor(tick) * tickMs) / 1000);
	const day = Math.floor(total / 86_400) + 1;
	const s = total % 86_400;
	return `Day ${day} · ${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** A speed multiplier: `0.5×`, `2×`, `37×`. */
export function formatSpeed(speed: number): string {
	const rounded = speed >= 10 ? Math.round(speed) : Math.round(speed * 10) / 10;
	return `${rounded}×`;
}

/** A sim duration in ticks as `1h 02m`, `3m 05s` or `12s`. */
export function formatDuration(ticks: number, tickMs: number): string {
	const s = Math.max(0, Math.round((ticks * tickMs) / 1000));
	if (s >= 3600) return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
	if (s >= 60) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
	return `${s}s`;
}

/** Whether the speed reached is noticeably below the speed asked for. */
export const lagging = (asked: number, reached: number): boolean => reached < asked * 0.9;
