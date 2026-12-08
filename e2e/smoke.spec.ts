import { test as base, expect } from '@playwright/test';

/**
 * Every test runs twice: against the page's own Web Worker, and (project `chromium-sidecar`) with
 * the sim in the sidecar, through `?sim=` on each page the test opens. The UI must not tell them apart.
 */
const test = base.extend<{ sim: string | null }>({
	sim: [null, { option: true }],
	page: async ({ page, sim }, use) => {
		if (sim) {
			const goto = page.goto.bind(page);
			page.goto = (url, options) => goto(`${url}${url.includes('?') ? '&' : '?'}sim=${encodeURIComponent(sim)}`, options);
		}
		await use(page);
	}
});

/** The page's test hook (apps/web/src/scene/E2EHook.tsx), on with `?e2e=1`. */
interface E2EApi {
	screenPosOf(id: number): { x: number; y: number } | null;
	robotIds(): number[];
}

declare global {
	interface Window {
		__manufact?: E2EApi | undefined;
	}
}

test('the app loads, the sim runs, clicking a robot opens its inspector, and a fault can be injected', async ({ page, sim }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text());
	});

	await page.goto('/?e2e=1&speed=4');
	const clock = page.getByTestId('clock');
	await expect(clock).toBeVisible();
	const before = (await clock.textContent()) ?? '';
	await expect(clock).not.toHaveText(before, { timeout: 15_000 });
	// The engine tag shows only when the sim runs in the sidecar.
	await expect(page.getByTestId('engine')).toHaveCount(sim ? 1 : 0);

	await page.waitForFunction(() => (window.__manufact?.robotIds().length ?? 0) > 0);
	// Hold robots still so a projected position is still right when the click lands.
	await page.getByRole('button', { name: 'Pause' }).click();
	await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();

	const ids = await page.evaluate(() => window.__manufact?.robotIds() ?? []);
	let opened: number | null = null;
	// A robot parked under a pod is hidden by it, so the click selects the pod: try the next robot.
	for (const id of ids) {
		const pos = await page.evaluate((robot) => window.__manufact?.screenPosOf(robot) ?? null, id);
		if (!pos) continue;
		await page.mouse.click(pos.x, pos.y);
		const heading = page.getByTestId('inspector').locator('h2');
		if (await heading.isVisible()) {
			const text = ((await heading.textContent()) ?? '').toLowerCase();
			if (text === `robot ${id}`) {
				opened = id;
				break;
			}
		}
	}
	expect(opened, 'no robot could be clicked').not.toBeNull();
	const inspector = page.getByTestId('inspector');
	await expect(inspector.locator('h2')).toHaveText(new RegExp(`robot ${opened}`, 'i'));
	await expect(inspector.getByText('Battery', { exact: true })).toBeVisible();

	// Inject a motor stall from the inspector's menu; it shows in the faults panel once the sim runs on.
	await inspector.getByLabel('Fault to inject').selectOption('robotStall');
	await inspector.getByRole('button', { name: 'Inject' }).click();
	await page.getByRole('button', { name: 'Play' }).click();
	const panel = page.getByTestId('faults-panel');
	await expect(panel.getByRole('button', { name: new RegExp(`Motor stall.*robot ${opened}`, 'i') })).toBeVisible({ timeout: 15_000 });
	await expect(inspector.getByRole('button', { name: 'Resolve now' })).toBeVisible();
	expect(errors).toEqual([]);
});

test('a pallet floor runs: its scenarios are grouped, a forklift opens in the inspector and takes a fault', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text());
	});
	await page.goto('/?e2e=1&facility=palletShip&speed=8');
	const clock = page.getByTestId('clock');
	await expect(clock).toBeVisible();
	const before = (await clock.textContent()) ?? '';
	await expect(clock).not.toHaveText(before, { timeout: 15_000 });
	// The pallet presets sit in their own group, and this run is the small cross-dock.
	const picker = page.getByLabel('Scenario');
	await expect(picker.locator('optgroup[label="Pallet shipping"] option')).toHaveCount(3);
	await expect(picker.locator('option:checked')).toHaveText('Pallet cross-dock (small)');

	await page.waitForFunction(() => (window.__manufact?.robotIds().length ?? 0) > 0);
	await page.getByRole('button', { name: 'Pause' }).click();
	await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
	const ids = await page.evaluate(() => window.__manufact?.robotIds() ?? []);
	let opened: number | null = null;
	// A forklift carrying a pallet may be hidden by it, so the click selects the pallet: try the next one.
	for (const id of ids) {
		const pos = await page.evaluate((robot) => window.__manufact?.screenPosOf(robot) ?? null, id);
		if (!pos) continue;
		await page.mouse.click(pos.x, pos.y);
		const heading = page.getByTestId('inspector').locator('h2');
		if ((await heading.isVisible()) && ((await heading.textContent()) ?? '').toLowerCase() === `robot ${id}`) {
			opened = id;
			break;
		}
	}
	expect(opened, 'no forklift could be clicked').not.toBeNull();
	const inspector = page.getByTestId('inspector');
	await inspector.getByLabel('Fault to inject').selectOption('robotStall');
	await inspector.getByRole('button', { name: 'Inject' }).click();
	await page.getByRole('button', { name: 'Play' }).click();
	await expect(page.getByTestId('faults-panel').getByRole('button', { name: new RegExp(`Motor stall.*robot ${opened}`, 'i') })).toBeVisible(
		{
			timeout: 15_000
		}
	);
	// The orders panel offers the pallet floor's statuses, not the tote floor's.
	await expect(page.getByRole('button', { name: /^staged/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^picking/ })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('the congestion demo runs, with its primary robot and planning metrics', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text());
	});
	await page.goto('/?e2e=1&facility=congestion&speed=8');
	const clock = page.getByTestId('clock');
	await expect(clock).toBeVisible();
	const before = (await clock.textContent()) ?? '';
	await expect(clock).not.toHaveText(before, { timeout: 15_000 });
	const picker = page.getByLabel('Scenario');
	await expect(picker.locator('optgroup[label="Congestion demo"] option')).toHaveCount(2);
	await expect(picker.locator('option:checked')).toHaveText('Congestion demo (small)');
	// 7 × 7 open cells, 2 left free, plus the primary robot.
	await page.waitForFunction(() => (window.__manufact?.robotIds().length ?? 0) === 48);
	await page.getByRole('button', { name: 'Metrics' }).click();
	const tiles = page.getByTestId('planning-tiles');
	await expect(tiles).toBeVisible();
	await expect(tiles.getByText('Plan calls')).toBeVisible();
	await expect
		.poll(async () => Number((await tiles.locator('.tile').first().locator('.tile-value').textContent()) ?? '0'), { timeout: 15_000 })
		.toBeGreaterThan(0);
	// No orders on this floor, so no orders export.
	await expect(page.getByRole('button', { name: 'Orders CSV' })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('a setting applied from the settings panel changes the running scenario and the URL', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/?e2e=1');
	await expect(page.getByTestId('clock')).toBeVisible();
	await page.getByRole('button', { name: 'Settings' }).click();
	const panel = page.getByTestId('settings');
	await panel.getByLabel('Orders per hour').fill('90');
	await panel.getByRole('button', { name: 'Apply now' }).click();
	await expect(page).toHaveURL(/ordersPerHour=90/);
	// A start-only setting can't apply now: the panel says a restart is needed.
	await panel.getByLabel(/^Robots/).fill('6');
	await expect(panel.getByTestId('needs-restart')).toHaveText(/Robots/);
	await expect(panel.getByRole('button', { name: 'Apply now' })).toBeDisabled();
	await panel.getByRole('button', { name: 'Restart with these settings' }).click();
	await expect(page).toHaveURL(/robots=6/);
	expect(errors).toEqual([]);
});

test('a built-in scenario exports to a file that imports back to the same scenario', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/?e2e=1');
	await expect(page.getByTestId('clock')).toBeVisible();
	const picker = page.getByLabel('Scenario');
	await picker.selectOption({ label: 'Faults on' });
	await expect(page).toHaveURL(/robotFaultsPerHour=6/);
	await page.getByRole('button', { name: 'Settings' }).click();
	const panel = page.getByTestId('settings');
	const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export scenario' }).click()]);
	expect(download.suggestedFilename()).toBe('manufact-faults-on-seed42.json');
	const file = await download.path();

	// Back to the small floor, then import the file: the faults scenario is running again.
	await picker.selectOption({ label: 'Small floor' });
	await expect(page).not.toHaveURL(/robotFaultsPerHour/);
	await panel.getByTestId('import-scenario').setInputFiles(file);
	await expect(page).toHaveURL(/robotFaultsPerHour=6/);
	await expect(picker.locator('option:checked')).toHaveText('Faults on');

	// A bad file is refused with the problems listed, and the run carries on.
	await panel
		.getByTestId('import-scenario')
		.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"seed": 1.5}') });
	await expect(page.getByText(/Can't import bad\.json: format: /)).toBeVisible();
	expect(errors).toEqual([]);
});

test('the metrics dashboard charts the run and exports it as CSV', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/?e2e=1&speed=50');
	await expect(page.getByTestId('clock')).toBeVisible();
	await page.getByRole('button', { name: 'Metrics' }).click();
	const dashboard = page.getByTestId('dashboard');
	// A sample arrives each sim minute; at 50× the line has two points after about 2.5 s.
	await expect(dashboard.getByRole('img', { name: /^Open orders/ }).locator('path')).toHaveAttribute('d', /^M[\d.]+,[\d.]+L/, {
		timeout: 15_000
	});
	const [download] = await Promise.all([page.waitForEvent('download'), dashboard.getByRole('button', { name: 'Metrics CSV' }).click()]);
	expect(download.suggestedFilename()).toBe('manufact-small-seed42-metrics.csv');
	const text = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
	expect(text.startsWith('﻿minute,day,sim_time,')).toBe(true);
	expect(text.split('\r\n').length).toBeGreaterThan(2);
	expect(errors).toEqual([]);
});

test('the replay scrubber goes back in the run, and Live returns to the head', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/?e2e=1&speed=50');
	const clock = page.getByTestId('clock');
	// At 50× the run passes three sim-minutes in about 3.6 s. Past two minutes, so a seek to two
	// minutes lands behind the head, however the pause falls.
	await expect(clock).toHaveText(/00:0[3-9]:\d\d$/, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Pause' }).click();
	// Read the head once the pause has landed, or it is still moving.
	await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
	const scrubber = page.getByTestId('scrubber');
	const head = Number(await scrubber.getAttribute('max'));
	expect(head).toBeGreaterThan(1200);
	// Home goes to the start, then the arrow key a sim-minute on.
	await scrubber.focus();
	await page.keyboard.press('Home');
	await expect(clock).toHaveText(/00:00:00$/);
	await page.keyboard.press('ArrowRight');
	await expect(clock).toHaveText(/00:01:00$/);
	// Keys pressed before a seek lands move on from its target, not from where the run was.
	await page.keyboard.press('Home');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await expect(clock).toHaveText(/00:02:00$/);
	await expect(page.getByText('Replay · a change here branches the run')).toBeVisible();
	// The recording keeps its length while replaying.
	expect(Number(await scrubber.getAttribute('max'))).toBe(head);
	await page.getByRole('button', { name: 'Live ⏭' }).click();
	// The banner hides while seeking too: wait for the seek to land, then check the clock reached the head.
	await expect(page.getByText(/^Seeking to /)).toBeHidden();
	await expect(page.getByText('Replay · a change here branches the run')).toBeHidden();
	const seconds = Math.floor(head / 10);
	const hms = [seconds / 3600, (seconds / 60) % 60, seconds % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
	await expect(clock).toHaveText(new RegExp(`${hms}$`));
	expect(Number(await scrubber.inputValue())).toBe(head);
	expect(errors).toEqual([]);
});

test('a run exports as a replay that imports back, replays and is verified', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/?e2e=1&speed=50');
	const clock = page.getByTestId('clock');
	await expect(clock).toHaveText(/00:0[1-9]:\d\d$/, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Settings' }).click();
	const panel = page.getByTestId('settings');
	const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export replay' }).click()]);
	expect(download.suggestedFilename()).toBe('manufact-small-seed42-replay.json');
	const file = await download.path();

	// Importing it starts the recorded run again from the start, replaying, and checks it as it goes.
	await panel.getByTestId('import-replay').setInputFiles(file);
	await expect(page.getByText('Replay · a change here branches the run')).toBeVisible();
	await expect(page.getByText(/Replay verified: all \d+ checkpoints match the recording\./)).toBeVisible({ timeout: 20_000 });
	await expect(page.getByText(/diverged/)).toHaveCount(0);

	// A replay from another engine is refused, and the run carries on.
	const other = JSON.stringify({ format: 'manufact-replay', engine: '0.0.1' });
	await panel.getByTestId('import-replay').setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(other) });
	await expect(
		page.getByText(/Can't import old\.json: made with engine 0\.0\.1; this is .*; replays only reproduce on the same engine/)
	).toBeVisible();
	// The run is still live: no offer to drop it for the worker.
	await expect(page.getByRole('button', { name: "Use this window's worker instead" })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test('switching engines asks first, and a sidecar the page cannot reach offers the worker instead', async ({ page, sim }) => {
	test.skip(!sim, 'needs a sidecar to switch from');
	await page.goto('/?e2e=1&speed=4');
	const clock = page.getByTestId('clock');
	await expect(clock).toBeVisible();
	await page.getByRole('button', { name: 'Settings' }).click();
	const panel = page.getByTestId('settings');
	const engine = panel.getByLabel('Simulation runs in');

	// Choosing the worker only asks; cancelling keeps the run in the sidecar.
	await engine.selectOption('worker');
	const confirm = panel.getByTestId('engine-confirm');
	await expect(confirm).toContainText('export a replay first');
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirm).toHaveCount(0);
	await expect(engine).toHaveValue('sidecar');
	await expect(page).toHaveURL(/sim=/);

	// Confirming restarts in this window, and the sidecar stays on offer to switch back.
	await engine.selectOption('worker');
	await confirm.getByRole('button', { name: 'Restart in this window' }).click();
	await expect(page).not.toHaveURL(/sim=/);
	await expect(page.getByTestId('engine')).toHaveCount(0);
	const before = (await clock.textContent()) ?? '';
	await expect(clock).not.toHaveText(before, { timeout: 15_000 });
	await page.getByRole('button', { name: 'Settings' }).click();
	await expect(panel.getByLabel('Simulation runs in')).toHaveValue('worker');

	// A sidecar that isn't there: the error offers the worker, which runs the same scenario.
	await page.goto(`/?e2e=1&speed=4&preset=medium&sim=${encodeURIComponent('ws://127.0.0.1:9')}`);
	await expect(page.getByText(/can't reach the simulation sidecar at ws:\/\/127\.0\.0\.1:9/)).toBeVisible();
	await page.getByRole('button', { name: "Use this window's worker instead" }).click();
	await expect(page).toHaveURL(/preset=medium/);
	await expect(page).not.toHaveURL(/sim=/);
	const start = (await clock.textContent()) ?? '';
	await expect(clock).not.toHaveText(start, { timeout: 15_000 });
});
