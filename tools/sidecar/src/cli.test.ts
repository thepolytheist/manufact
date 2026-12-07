import { describe, expect, it } from 'vitest';
import { parseArgs } from './cli';

describe('parseArgs', () => {
	it('reads the port, extra origins and the stdin switch', () => {
		expect(parseArgs([])).toEqual({ port: 8787, allowOrigins: [], exitWithStdin: false });
		expect(
			parseArgs(['--port', '0', '--allow-origin', 'https://a.example', '--allow-origin', 'http://b.example:8080', '--exit-with-stdin'])
		).toEqual({
			port: 0,
			allowOrigins: ['https://a.example', 'http://b.example:8080'],
			exitWithStdin: true
		});
	});

	it('refuses bad values with a reason', () => {
		expect(() => parseArgs(['--port'])).toThrow(/needs a value/);
		expect(() => parseArgs(['--port', '70000'])).toThrow(/0 to 65535/);
		expect(() => parseArgs(['--port', ' '])).toThrow(/0 to 65535/);
		expect(() => parseArgs(['--allow-origin', 'nope'])).toThrow(/an origin like/);
		expect(() => parseArgs(['--allow-origin', 'https://a.example/path'])).toThrow(/an origin like https:\/\/a\.example/);
		expect(() => parseArgs(['--verbose'])).toThrow(/unknown option/);
	});
});
