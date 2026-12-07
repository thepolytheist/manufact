/**
 * Where the bundled sidecar goes. Tauri's `externalBin` wants each binary next to `src-tauri` as
 * `<name>-<target triple>[.exe]`, and installs it beside the app as `<name>[.exe]`.
 */

export const SIDECAR_NAME = 'manufact-sim';

/** The host's target triple from `rustc -vV` output (its `host:` line). */
export function hostTriple(rustcVersion: string): string {
	const line = rustcVersion.split(/\r?\n/).find((l) => l.startsWith('host: '));
	if (!line) throw new Error('rustc -vV printed no host line; is Rust installed?');
	return line.slice('host: '.length).trim();
}

/** The file name Tauri expects for the sidecar built for `triple`. */
export function sidecarFile(triple: string): string {
	return `${SIDECAR_NAME}-${triple}${triple.includes('windows') ? '.exe' : ''}`;
}

/** Bun's `--target` for a Rust target triple: the sidecar is compiled for the same machine. */
export function bunTarget(triple: string): string {
	const arch = triple.startsWith('aarch64') ? 'arm64' : triple.startsWith('x86_64') ? 'x64' : null;
	const os = triple.includes('apple-darwin')
		? 'darwin'
		: triple.includes('windows')
			? 'windows'
			: triple.includes('linux')
				? 'linux'
				: null;
	if (!arch || !os) throw new Error(`no Bun build for ${triple}`);
	return `bun-${os}-${arch}`;
}
