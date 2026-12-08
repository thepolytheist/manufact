import { isToteFloor, parseScenario, type Scenario, scenarioFacility } from '@manufact/protocol';
import { DEFAULT_SETTINGS, type Picker } from '@manufact/sim-core';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { bridge } from '../state/bridge';
import { engineSearch } from '../state/socket';
import { dispatch, useApp } from '../state/store';
import { downloadText, readFileText, readReplayFile, readScenarioFile, scenarioFile, startImport } from './files';
import {
	changes,
	type Field,
	fieldId,
	fieldProblem,
	fieldsFor,
	fromDisplay,
	GROUPS,
	needsRestart,
	pickerSlots,
	pickersFrom,
	readField,
	rebase,
	stationLimit,
	toDisplay,
	writeField
} from './settingsFields';

/** Groups open when the panel opens. */
const OPEN_GROUPS = new Set<string>(['Run', 'Floor', 'Fleet and robots', 'Orders']);

/** The settings panel: edit a draft of the running scenario, then apply it now or restart with it. */
export function SettingsPanel() {
	const open = useApp((s) => s.settingsOpen);
	const current = useApp((s) => s.scenario);
	if (!open || !current) return null;
	return <SettingsForm current={current} />;
}

function SettingsForm({ current }: { current: Scenario }) {
	const [base, setBase] = useState(current);
	const [draft, setDraft] = useState(current);
	/** Text typed into number fields that isn't a number yet, by field id. */
	const [typed, setTyped] = useState<Record<string, string>>({});
	// The run changed under the panel (a speed change, an applied setting, a new load): keep the edits, follow the rest.
	if (current !== base) {
		setDraft(rebase(base, draft, current));
		setBase(current);
	}

	const parsed = useMemo(() => parseScenario(draft), [draft]);
	const fields = fieldsFor(scenarioFacility(draft));
	const issues = new Map<string, string>();
	const general: string[] = [];
	if (!parsed.ok) {
		for (const issue of parsed.issues) {
			const [at, key] = issue.path;
			const id = at === 'settings' || at === 'floor' ? (key === undefined ? null : `${at}.${key}`) : at === undefined ? null : `run.${at}`;
			if (id && fields.some((f) => fieldId(f.ref) === id) && !issues.has(id)) issues.set(id, issue.message);
			else general.push(issue.message);
		}
	}
	// Only text in a field the panel shows counts: one left over from another floor's fields can't be seen or fixed.
	const unfinished = fields.some((f) => fieldId(f.ref) in typed);
	const valid = parsed.ok && !unfinished;
	const diff = changes(current, draft);
	const canApply = valid && diff.any && diff.restart.length === 0;

	const edit = (field: Field, value: unknown) => setDraft((d) => writeField(d, field.ref, value));
	const reset = () => {
		setDraft(current);
		setTyped({});
	};
	const apply = () => {
		if (Object.keys(diff.settings).length > 0) bridge().send({ type: 'updateSettings', settings: diff.settings });
		if (diff.speed !== null) bridge().send({ type: 'setSpeed', speed: diff.speed });
	};
	const restart = () => {
		if (!parsed.ok) return;
		useApp.setState({ notice: null });
		bridge().send({ type: 'load', scenario: parsed.scenario });
	};

	return (
		<aside className="inspector settings" aria-label="Settings" data-testid="settings">
			<div className="sticky">
				<header>
					<h2>Settings</h2>
					<button type="button" aria-label="Close" onClick={() => useApp.setState({ settingsOpen: false })}>
						×
					</button>
				</header>
				<div className="settings-actions">
					<button
						type="button"
						className={canApply ? 'on' : ''}
						disabled={!canApply}
						onClick={apply}
						title="Change the running sim at the next tick"
					>
						Apply now
					</button>
					<button type="button" disabled={!valid} onClick={restart} title="Start a new run with these settings">
						Restart with these settings
					</button>
					<button type="button" disabled={!diff.any && !unfinished} onClick={reset}>
						Reset
					</button>
				</div>
				<ScenarioFiles current={current} />
				<ReplayFiles />
				<Engine />
			</div>
			{diff.restart.length > 0 && (
				<p className="muted" data-testid="needs-restart">
					Needs a restart: {diff.restart.map((f) => f.label).join(', ')}.
				</p>
			)}
			{general.map((g) => (
				<p key={g} className="field-error" role="alert">
					{g}
				</p>
			))}
			{GROUPS.filter((group) => fields.some((f) => f.group === group)).map((group) => (
				<details key={group} open={OPEN_GROUPS.has(group)}>
					<summary>{group}</summary>
					<div className="fields">
						{fields
							.filter((f) => f.group === group)
							.map((field) => {
								const id = fieldId(field.ref);
								const error = typed[id] !== undefined ? 'enter a number' : (issues.get(id) ?? null);
								return (
									<FieldRow
										key={id}
										field={field}
										draft={draft}
										changed={JSON.stringify(readField(draft, field.ref)) !== JSON.stringify(readField(current, field.ref))}
										error={error}
										text={typed[id]}
										onText={(text) => {
											const n = text.trim() === '' ? Number.NaN : Number(text);
											setTyped(({ [id]: _, ...rest }) => (Number.isFinite(n) ? rest : { ...rest, [id]: text }));
											if (Number.isFinite(n)) edit(field, fromDisplay(field, n));
										}}
										onValue={(value) => edit(field, value)}
									/>
								);
							})}
					</div>
				</details>
			))}
		</aside>
	);
}

function FieldRow(props: {
	field: Field;
	draft: Scenario;
	changed: boolean;
	error: string | null;
	text: string | undefined;
	onText: (text: string) => void;
	onValue: (value: unknown) => void;
}) {
	const { field, draft, changed, error, text } = props;
	const id = `field-${fieldId(field.ref)}`;
	const value = readField(draft, field.ref);
	// A problem the field has on its own, checked as the user types; the schema's checks across fields come in `error`.
	const own = text === undefined ? fieldProblem(field.ref, value, scenarioFacility(draft)) : null;
	const message = error ?? own;
	let input: ReactNode;
	if (field.kind === 'choice') {
		input = (
			<select id={id} value={String(value)} onChange={(e) => props.onValue(e.target.value)}>
				{(field.options ?? []).map((o) => (
					<option key={o} value={o}>
						{o}
					</option>
				))}
			</select>
		);
	} else if (field.kind === 'pickers') {
		const picker = (draft.settings.picker ?? DEFAULT_SETTINGS.picker) as Picker;
		// Only tote floors have pick stations, and only their fields include this one.
		const slots = !isToteFloor(draft.floor) ? [] : pickerSlots(value as Picker[], draft.floor.stations, stationLimit(draft.floor.width));
		input = (
			<span className="pickers" id={id}>
				{slots.length === 0 && <span className="muted">Set a valid number of pick stations first.</span>}
				{slots.map((slot, i) => (
					<select
						// biome-ignore lint/suspicious/noArrayIndexKey: one select per station, by position
						key={i}
						aria-label={`Station ${i + 1} picker`}
						value={slot}
						onChange={(e) => {
							const next = [...slots];
							next[i] = e.target.value as Picker | '';
							props.onValue(pickersFrom(next, picker));
						}}
					>
						<option value="">{`S${i + 1}: ${picker}`}</option>
						<option value="human">{`S${i + 1}: human`}</option>
						<option value="arm">{`S${i + 1}: arm`}</option>
					</select>
				))}
			</span>
		);
	} else {
		input = (
			<input
				id={id}
				type="number"
				step={field.step}
				aria-invalid={message !== null}
				value={text ?? String(toDisplay(field, value as number))}
				onChange={(e) => props.onText(e.target.value)}
			/>
		);
	}
	return (
		<div className={`field${changed ? ' changed' : ''}`} data-field={fieldId(field.ref)}>
			<label htmlFor={id} title={field.help}>
				{field.label}
				{needsRestart(field.ref) && (
					<span className="restart-mark" title="Takes effect on a restart">
						{' '}
						↻
					</span>
				)}
			</label>
			<span className="input">
				{input}
				{field.unit && <span className="unit">{field.unit}</span>}
			</span>
			{message && (
				<span className="field-error" role="alert">
					{message}
				</span>
			)}
		</div>
	);
}

/** Another run, or another import, started while an imported file was being read: the newer choice wins. */
function staleImport(name: string): string {
	return `Ignored ${name}: another run or import started while it was being read.`;
}

/**
 * Export the running scenario as a file, or import one and restart with it. The export holds the
 * settings as they stand now, so its run starts with any changes applied along the way.
 */
function ScenarioFiles({ current }: { current: Scenario }) {
	const input = useRef<HTMLInputElement>(null);
	const exportFile = () => {
		const { filename, text } = scenarioFile(current);
		downloadText(filename, text, 'application/json');
	};
	const importFile = async (file: File) => {
		const newest = startImport();
		const run = bridge().currentRun;
		const text = await readFileText(file);
		if (!text.ok) {
			dispatch({ type: 'error', message: text.message });
			return;
		}
		const read = readScenarioFile(text.text, file.name);
		if (!read.ok) {
			dispatch({ type: 'error', message: read.message });
			return;
		}
		if (!newest() || !bridge().loadIfStill(run, { type: 'load', scenario: read.scenario })) {
			dispatch({ type: 'error', message: staleImport(file.name) });
			return;
		}
		useApp.setState({ notice: read.notice });
	};
	return (
		<div className="settings-actions">
			<button type="button" onClick={exportFile} title="Save the scenario as it stands now; its run starts with today's settings">
				Export scenario
			</button>
			<button type="button" onClick={() => input.current?.click()} title="Load a scenario file and restart with it">
				Import scenario…
			</button>
			<input
				ref={input}
				type="file"
				accept=".json,application/json"
				hidden
				data-testid="import-scenario"
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = '';
					if (file) void importFile(file);
				}}
			/>
		</div>
	);
}

/**
 * Export the run recorded so far as a replay file, or import one and play it from its start. A
 * replay reproduces the run tick for tick; its checkpoints are verified as it plays.
 */
function ReplayFiles() {
	const input = useRef<HTMLInputElement>(null);
	const importFile = async (file: File) => {
		const newest = startImport();
		const run = bridge().currentRun;
		const text = await readFileText(file);
		if (!text.ok) {
			dispatch({ type: 'error', message: text.message });
			return;
		}
		const read = readReplayFile(text.text, file.name);
		if (!read.ok) {
			dispatch({ type: 'error', message: read.message });
			return;
		}
		if (!newest() || !bridge().loadIfStill(run, { type: 'loadReplay', replay: read.replay }))
			dispatch({ type: 'error', message: staleImport(file.name) });
	};
	return (
		<div className="settings-actions">
			<button
				type="button"
				onClick={() => bridge().exportFile('replay')}
				title="Save the run so far, every change included, to play back exactly"
			>
				Export replay
			</button>
			<button type="button" onClick={() => input.current?.click()} title="Load a replay file and play it from its start">
				Import replay…
			</button>
			<input
				ref={input}
				type="file"
				accept=".json,application/json"
				hidden
				data-testid="import-replay"
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = '';
					if (file) void importFile(file);
				}}
			/>
		</div>
	);
}

/**
 * Where the simulation runs, when a sidecar is on offer: in this window's Web Worker, or in the
 * sidecar process. Switching reloads the page with the same scenario on the other engine, which
 * restarts the run, so the page asks first (in the page: a webview may not show `confirm`).
 */
function Engine() {
	const available = useApp((s) => s.sidecarAvailable);
	const inUse = useApp((s) => s.sidecar);
	const [pending, setPending] = useState<'worker' | 'sidecar' | null>(null);
	if (!available) return null;
	const current = inUse ? 'sidecar' : 'worker';
	return (
		<>
			<label className="engine-choice" title="The sidecar runs the same simulation in its own process, outside the page">
				Simulation runs in
				<select
					value={pending ?? current}
					onChange={(e) => {
						const next = e.target.value === 'sidecar' ? 'sidecar' : 'worker';
						setPending(next === current ? null : next);
					}}
				>
					<option value="worker">this window (worker)</option>
					<option value="sidecar">the native sidecar</option>
				</select>
			</label>
			{pending && (
				<div className="engine-confirm" data-testid="engine-confirm">
					<p>
						Switching restarts the run with the same scenario. Its recording, and any replay you imported, aren't kept: export a replay
						first to keep them.
					</p>
					<div className="settings-actions">
						<button
							type="button"
							className="on"
							onClick={() => {
								const search = engineSearch(window.location.search, pending === 'sidecar' ? available : null);
								window.location.assign(`${window.location.pathname}${search}`);
							}}
						>
							Restart {pending === 'sidecar' ? 'in the sidecar' : 'in this window'}
						</button>
						<button type="button" onClick={() => setPending(null)}>
							Cancel
						</button>
					</div>
				</div>
			)}
		</>
	);
}
