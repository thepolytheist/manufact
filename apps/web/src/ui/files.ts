/**
 * Scenario files: what an export writes and an import reads. The file is the scenario as JSON,
 * stamped with the engine version that wrote it. Saving goes through a download and loading
 * through a file picker, so nothing is kept in the browser.
 */
import { type ExportKind, parseReplay, parseScenario, type Replay, type Scenario } from '@manufact/protocol';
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

/**
 * The name of an export of a run of this scenario: `manufact-small-seed42-metrics.csv`,
 * or `manufact-small-seed42-replay.json` for a replay.
 */
export function exportFileName(scenario: Scenario, what: ExportKind): string {
	return scenarioFileName(scenario).replace(/\.json$/, what === 'replay' ? '-replay.json' : `-${what}.csv`);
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

export type ImportedReplay = { ok: true; replay: Replay } | { ok: false; message: string };

/** Reads an imported replay file, or says why it can't be played (another engine's, say). */
export function readReplayFile(text: string, fileName: string): ImportedReplay {
	const result = parseReplay(text);
	return result.ok ? result : { ok: false, message: `Can't import ${fileName}: ${result.problems.join('; ')}` };
}

/** A picked file's text, or a message naming the file when it can't be read (removed, or no permission). */
export async function readFileText(
	file: Pick<File, 'name' | 'text'>
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
	try {
		return { ok: true, text: await file.text() };
	} catch (error) {
		return { ok: false, message: `Can't read ${file.name}: ${error instanceof Error ? error.message : String(error)}` };
	}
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

let importsStarted = 0;

/**
 * Notes that the user picked a file to import, before it is read. The returned check is true while
 * no later import has started: a newer pick wins over an older file that finishes reading later.
 */
export function startImport(): () => boolean {
	const mine = ++importsStarted;
	return () => importsStarted === mine;
}
