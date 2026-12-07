// Smoke mode (MANUFACT_SMOKE=worker|sidecar): runs in the window before the page does. It points the
// page at the engine under test, then watches it: once the sim clock passes 30 seconds with robots
// on the floor and no error, the app exits 0; an error exits 1. The app exits 1 on its own after 60 s.
(() => {
	const info = window.__MANUFACT__ ?? {};
	const report = (ok, detail) => window.__TAURI_INTERNALS__.invoke('smoke_report', { ok, detail });
	const params = new URLSearchParams(location.search);
	params.set('e2e', '1');
	params.set('speed', '10');
	if (info.smoke === 'sidecar') {
		if (!info.sidecar) {
			addEventListener('DOMContentLoaded', () => report(false, 'the sidecar did not start'));
			return;
		}
		params.set('sim', info.sidecar);
	}
	history.replaceState(null, '', `${location.pathname}?${params}`);
	const timer = setInterval(() => {
		const alert = document.querySelector('[role="alert"]');
		if (alert) {
			clearInterval(timer);
			report(false, `${info.smoke}: ${alert.textContent}`);
			return;
		}
		const clock = document.querySelector('[data-testid="clock"]')?.textContent ?? '';
		const m = /(\d+):(\d+):(\d+)/.exec(clock);
		const seconds = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
		const robots = window.__manufact?.robotIds().length ?? 0;
		const sidecarTag = document.querySelector('[data-testid="engine"]') !== null;
		if (seconds >= 30 && robots > 0 && sidecarTag === (info.smoke === 'sidecar')) {
			clearInterval(timer);
			report(true, `${info.smoke}: ${robots} robots, clock at ${clock}`);
		}
	}, 250);
})();
