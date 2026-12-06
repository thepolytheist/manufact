/**
 * Scenario files: what an export writes and an import reads. The file is the scenario as JSON,
 * stamped with the engine version that wrote it. Saving goes through a download and loading
 * through a file picker, so nothing is kept in the browser.
 */
import { type ExportKind, parseScenario, type Scenario } from '@manufact/protocol';
import { ENGINE_VERSION } from '@manufact/sim-core';

/** A name safe in a file name: lower case, letters and digits joined by dashes. */
const slug = (text: string): string =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'scenario';

export function scenarioFileName(scenario: Scenario): string {
	return `manufact-${slug(scenario.name ?? scenario.floor.preset ?? 'custom')}-seed${scenario.seed}.json`;
}

/** The name of a CSV export of a run of this scenario, e.g. `manufact-small-seed42-metrics.csv`. */
export function csvFileName(scenario: Scenario, what: ExportKind): string {
	return scenarioFileName(scenario).replace(/\.json$/, `-${what}.csv`);
}

/** The file an export writes: the scenario, stamped with this engine's version, pretty-printed. */
export function scenarioFile(scenario: Scenario): { filename: string; text: string } {
	return { filename: scenarioFileName(scenario), text: `${JSON.stringify({ ...scenario, engine: ENGINE_VERSION }, null, '\t')}\n` };
}

export type Imported = { ok: true; scenario: Scenario; notice: string | null } | { ok: false; message: string };

/** Reads an imported file: the scenario to load and any notice, or why it can't be loaded. */
export function readScenarioFile(text: string, fileName: string): Imported {
	const result = parseScenario(text);
	if (!result.ok) return { ok: false, message: `Can't import ${fileName}: ${result.problems.join('; ')}` };
	const { engine } = result.scenario;
	const notice =
		engine !== undefined && engine !== ENGINE_VERSION
			? `${fileName} was made with engine ${engine}; this is ${ENGINE_VERSION}, so results may differ.`
			: null;
	return { ok: true, scenario: result.scenario, notice };
}

/** Saves text as a file through the browser's download. */
export function downloadText(filename: string, text: string, type: string): void {
	const url = URL.createObjectURL(new Blob([text], { type }));
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	a.click();
	// Give the download a moment to start before the URL goes.
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
