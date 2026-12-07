/**
 * Builds the sidecar into one executable for this machine, where Tauri bundles it from:
 * `src-tauri/binaries/manufact-sim-<triple>[.exe]`. Needs Bun (`bun build --compile`) and Rust.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { bunTarget, hostTriple, sidecarFile } from './names';

const app = join(import.meta.dirname, '..');
const triple = hostTriple(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }));
const out = join(app, 'src-tauri', 'binaries', sidecarFile(triple));
mkdirSync(join(app, 'src-tauri', 'binaries'), { recursive: true });
const entry = join(app, '..', '..', 'tools', 'sidecar', 'src', 'main.ts');
execFileSync('bun', ['build', entry, '--compile', `--target=${bunTarget(triple)}`, '--outfile', out], { stdio: 'inherit' });
console.log(`sidecar built: ${out}`);
