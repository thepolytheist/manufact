import { LAYOUT_PRESETS, type LayoutPreset, presetLayout } from '@manufact/layouts';
import { createSim, ENGINE_VERSION } from '@manufact/sim-core';

export interface Options {
	preset: LayoutPreset;
	ticks: number;
}

const USAGE = `Usage: pnpm headless [--preset ${LAYOUT_PRESETS.join('|')}] [--ticks N]`;

/** Parse CLI arguments. Throws an Error whose message is suitable for the user. */
export function parseArgs(argv: readonly string[]): Options {
	const opts: Options = { preset: 'small', ticks: 600 };
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i];
		const value = argv[i + 1];
		if (flag === '--preset' && value !== undefined) {
			if (!(LAYOUT_PRESETS as string[]).includes(value)) throw new Error(`Unknown preset "${value}".\n${USAGE}`);
			opts.preset = value as LayoutPreset;
			i++;
		} else if (flag === '--ticks' && value !== undefined) {
			// Number('') and Number('  ') are 0, so reject blank operands before converting.
			const ticks = value.trim() === '' ? Number.NaN : Number(value);
			if (!Number.isInteger(ticks) || ticks < 0) throw new Error(`--ticks must be a non-negative integer.\n${USAGE}`);
			opts.ticks = ticks;
			i++;
		} else {
			throw new Error(`Unexpected argument "${flag}".\n${USAGE}`);
		}
	}
	return opts;
}

/** Run a headless simulation and return the summary line. */
export function run(opts: Options): string {
	const sim = createSim({ layout: presetLayout(opts.preset) });
	sim.step(opts.ticks);
	return `manufact sim-core ${ENGINE_VERSION}: preset=${opts.preset} ticks=${sim.state.clock.tick} simTime=${sim.elapsedMs() / 1000}s`;
}
