import { describe, expect, it } from 'vitest';
import { bunTarget, hostTriple, sidecarFile } from './names';

describe('sidecar names', () => {
	it("reads the host triple from rustc's version output", () => {
		const out = 'rustc 1.97.0 (2d8144b78 2026-07-07)\nbinary: rustc\nhost: x86_64-unknown-linux-gnu\nrelease: 1.97.0\n';
		expect(hostTriple(out)).toBe('x86_64-unknown-linux-gnu');
		expect(hostTriple(out.replaceAll('\n', '\r\n'))).toBe('x86_64-unknown-linux-gnu');
		expect(() => hostTriple('nothing')).toThrow(/no host line/);
	});

	it('names the binary the way Tauri looks for it, and picks the matching Bun target', () => {
		expect(sidecarFile('x86_64-unknown-linux-gnu')).toBe('manufact-sim-x86_64-unknown-linux-gnu');
		expect(sidecarFile('x86_64-pc-windows-msvc')).toBe('manufact-sim-x86_64-pc-windows-msvc.exe');
		expect(bunTarget('x86_64-unknown-linux-gnu')).toBe('bun-linux-x64');
		expect(bunTarget('aarch64-apple-darwin')).toBe('bun-darwin-arm64');
		expect(bunTarget('x86_64-apple-darwin')).toBe('bun-darwin-x64');
		expect(bunTarget('x86_64-pc-windows-msvc')).toBe('bun-windows-x64');
		expect(() => bunTarget('riscv64gc-unknown-linux-gnu')).toThrow(/no Bun build/);
	});
});
