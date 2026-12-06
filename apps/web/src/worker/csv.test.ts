import { presetLayout } from '@manufact/layouts';
import { createSim } from '@manufact/sim-core';
import { describe, expect, it } from 'vitest';
import { elapsed, METRICS_HEADER, metricsCsv, ORDERS_HEADER, ordersCsv, plain, toCsv } from './csv';

/** A strict RFC 4180 reader: CRLF records, quoted fields with doubled quotes. Throws on anything else. */
function parseCsv(text: string): string[][] {
	expect(text.startsWith('\uFEFF')).toBe(true);
	const s = text.slice(1);
	const records: string[][] = [];
	let row: string[] = [];
	let i = 0;
	while (i < s.length) {
		let value = '';
		if (s[i] === '"') {
			i++;
			for (;;) {
				if (i >= s.length) throw new Error('unterminated quote');
				if (s[i] === '"') {
					if (s[i + 1] === '"') {
						value += '"';
						i += 2;
					} else {
						i++;
						break;
					}
				} else value += s[i++];
			}
		} else {
			while (i < s.length && s[i] !== ',' && s[i] !== '\r' && s[i] !== '\n') {
				if (s[i] === '"') throw new Error(`stray quote at ${i}`);
				value += s[i++];
			}
		}
		row.push(value);
		if (s[i] === ',') i++;
		else if (s[i] === '\r' && s[i + 1] === '\n') {
			records.push(row);
			row = [];
			i += 2;
		} else throw new Error(`expected , or CRLF at ${i}, found ${JSON.stringify(s[i])}`);
	}
	expect(row).toEqual([]);
	return records;
}

describe('toCsv', () => {
	it('quotes what needs quoting and reads back intact', () => {
		const rows = [
			['plain', 1.5, true, null],
			['a, b', 'say "hi"', 'two\nlines', 'cr\rhere']
		];
		const text = toCsv(['w', 'x', 'y', 'z'], rows);
		expect(text).toBe('\uFEFFw,x,y,z\r\nplain,1.5,yes,\r\n"a, b","say ""hi""","two\nlines","cr\rhere"\r\n');
		expect(parseCsv(text)).toEqual([
			['w', 'x', 'y', 'z'],
			['plain', '1.5', 'yes', ''],
			['a, b', 'say "hi"', 'two\nlines', 'cr\rhere']
		]);
	});

	it('writes numbers as plain decimals and times as elapsed h:mm:ss', () => {
		expect([plain(1e21), plain(1e-7), plain(0.1 + 0.2), plain(-2.5), plain(Number.NaN)]).toEqual([
			'1000000000000000000000',
			'0',
			'0.3',
			'-2.5',
			''
		]);
		expect([elapsed(0), elapsed(61_500), elapsed(95_400_000)]).toEqual(['0:00:00', '0:01:01', '26:30:00']);
	});
});

describe('run exports', () => {
	const sim = createSim({ seed: 5, layout: presetLayout('small'), settings: { ordersPerHour: 600, mislabelRate: 0.05 } });
	sim.step(2 * 36_000);

	it('the metrics CSV has one well-formed row per minute', { timeout: 60_000 }, () => {
		const records = parseCsv(metricsCsv(sim.state.metrics.series, sim.state.clock.tickMs));
		expect(records[0]).toEqual([...METRICS_HEADER]);
		expect(records).toHaveLength(1 + 120);
		for (const r of records) expect(r).toHaveLength(METRICS_HEADER.length);
		const col = (name: (typeof METRICS_HEADER)[number]) => METRICS_HEADER.indexOf(name);
		const last = records.at(-1) as string[];
		expect(last[col('minute')]).toBe('120');
		expect(last[col('sim_time')]).toBe('2:00:00');
		expect(Number(last[col('orders_shipped')])).toBe(sim.state.metrics.ordersShipped);
		// The rolling rate at minute 120 is the orders shipped over minutes 60 to 120.
		const at60 = records[60] as string[];
		expect(Number(last[col('orders_per_hour_rolling_60min')])).toBeCloseTo(
			Number(last[col('orders_shipped')]) - Number(at60[col('orders_shipped')]),
			6
		);
		for (const r of records.slice(1)) {
			const share = Number(r[col('robot_working_share_this_minute')]);
			expect(share >= 0 && share <= 1).toBe(true);
		}
	});

	it('leaves per-minute cells empty for the first sample kept after the cap', () => {
		const full = metricsCsv(sim.state.metrics.series, sim.state.clock.tickMs);
		// As if the cap had dropped the first 30 minutes.
		const capped = parseCsv(metricsCsv(sim.state.metrics.series.slice(30), sim.state.clock.tickMs));
		const col = (name: (typeof METRICS_HEADER)[number]) => METRICS_HEADER.indexOf(name);
		const first = capped[1] as string[];
		expect(first[col('minute')]).toBe('31');
		for (const name of [
			'cycle_time_mean_min_shipped_this_minute',
			'cycle_time_max_min_shipped_this_minute',
			'robot_working_share_this_minute',
			'station_idle_share_this_minute'
		] as const) {
			expect(first[col(name)]).toBe('');
		}
		// Every later row still has its minute before, and is as in the full file (but for the hourly
		// rates, which can only look back as far as the samples kept).
		const rates = [col('orders_per_hour_rolling_60min'), col('lines_per_hour_rolling_60min')];
		const unrated = (rows: string[][]) => rows.map((r) => r.filter((_, i) => !rates.includes(i)));
		expect(unrated(capped.slice(2))).toEqual(unrated(parseCsv(full).slice(32)));
	});

	it('the orders CSV has every order, from the sim state', () => {
		const records = parseCsv(ordersCsv(sim.state));
		expect(records[0]).toEqual([...ORDERS_HEADER]);
		expect(records).toHaveLength(1 + sim.state.metrics.ordersCreated);
		const shipped = records.filter((r) => r[1] === 'shipped');
		expect(shipped).toHaveLength(sim.state.metrics.ordersShipped);
		for (const r of shipped) {
			expect(r[8]).toMatch(/^\d+:\d\d:\d\d$/);
			expect(['yes', 'no']).toContain(r[10]);
		}
		expect(records.slice(1).some((r) => r[1] !== 'shipped' && r[8] === '')).toBe(true);
	});
});
