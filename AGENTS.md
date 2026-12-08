# AGENTS.md

Instructions for AI coding agents (and humans) working in this repository.

## What this is

Manufact is a 3D emulator of an automated warehouse: a tote-based goods-to-person fulfillment
center. It generates orders from user settings, orchestrates grid robots that carry shelf pods
to pick stations, and lets users inspect robots and orders and inject faults. It runs as a static
web page; the simulation runs in a Web Worker. Read [docs/architecture.md](docs/architecture.md)
before larger changes and [docs/roadmap.md](docs/roadmap.md) for what is planned. Work is tracked
as GitHub issues grouped into milestones M0–M9.

## Commands

Node 22 (see `.nvmrc`) and pnpm 10 (`corepack enable` picks the version from `package.json`).

```bash
pnpm install          # install everything; also enables the pre-commit hook
pnpm dev              # web app at http://localhost:5173
pnpm test             # all Vitest tests (packages, apps, tools and repo-level test/)
pnpm typecheck        # tsc -b across every workspace
pnpm lint             # Biome lint + format check
pnpm format           # Biome auto-fix and format
pnpm build            # production build of apps/web
pnpm headless --preset small --hours 1 --seed 42   # run the sim without a browser
pnpm headless --preset large --robots 200 --orders-per-hour 1000 --hours 0.5   # the large-floor benchmark
pnpm headless --scenario my-scenario.json --hours 1   # run a scenario file exported from the app
pnpm headless --facility palletShip --preset small --hours 1   # choose the kind of facility (tote goods-to-person, toteG2P, is the default)
pnpm headless --facility congestion --preset packed --hours 0.25   # the congestion pathfinding demo, with planning metrics
pnpm headless --replay my-replay.json                # play a replay file from the app; exits 1 if its hashes don't match
pnpm verify           # everything CI runs: typecheck, lint, test, build, ELI5 check, agent-ready grade
pnpm e2e              # build, then the Playwright smoke test in Chromium (CI runs it as its own job)
pnpm sidecar          # run the sim in its own process; open the app with ?sim=ws://127.0.0.1:8787
pnpm desktop:dev      # the desktop app (Tauri) against the dev server
pnpm desktop:build    # desktop installers into apps/desktop/src-tauri/target/release/bundle
```

Relative paths given to `pnpm headless` are taken from the directory you ran pnpm in. A replay run
cut short with `--ticks` or `--hours` still exits 0; check `verified.complete` in its summary for a
full verification.

Run a single package's tests with `pnpm vitest run packages/sim-core`.

The headless runner prints a one-line JSON summary ending in `stateHash`. Two runs with the same
`--seed` (and the same `--commands` log, one `{tick, seq, command}` record per line) must print the
same hash; `test/determinism.test.ts` checks this over a simulated hour.
Run `pnpm verify` before you call a change done. `pnpm verify` needs no browser; `pnpm e2e` needs Chromium
(`pnpm exec playwright install chromium` once, or set `PLAYWRIGHT_BROWSERS_PATH` to an existing install).
The app exposes `window.__manufact` test hooks only when the URL has `e2e=1`.

The desktop app needs Rust, Bun (it compiles the sidecar into one executable) and the Tauri prerequisites
(on Linux, the WebKitGTK 4.1 development packages). Nothing else does: `pnpm verify` and `pnpm e2e` need
neither, and CI builds the desktop app in its own workflow (`.github/workflows/desktop.yml`). Its smoke
mode, `MANUFACT_SMOKE=worker|sidecar`, runs a scenario on one engine and exits 0 or 1 (under `xvfb-run` on Linux).

## Repo map

| Path                | What it is                                                                    |
| ------------------- | ----------------------------------------------------------------------------- |
| `packages/sim-core` | Deterministic sim engine and facility modules. No DOM, no Node APIs.          |
| `packages/protocol` | Messages between the UI and the sim worker; the scenario schema and presets.  |
| `packages/runner`   | The sim's host loop: pacing, recording, seek, replay files, page messages.    |
| `packages/layouts`  | Facility layout presets and generators.                                       |
| `apps/web`          | Vite + React + React Three Fiber app (the 3D view and panels).                |
| `tools/headless`    | Node CLI that runs the sim without a browser (benchmarks, CI).                |
| `tools/sidecar`     | WebSocket server that runs the sim in its own process for the page.           |
| `apps/desktop`      | Tauri desktop shell: the web app in a window, with the sidecar bundled.       |
| `test/`             | Repo-level tests: workspace wiring, determinism rules and replay checks.      |
| `biome/`            | Custom Biome (GritQL) lint plugins.                                           |
| `docs/`             | Architecture and roadmap.                                                     |
| `scripts/`          | Backlog creator, vendored ELI5 checker and the SHA-pinned agent-ready grader. |

Workspace packages export their TypeScript source directly (`"exports": "./src/index.ts"`);
there is no per-package build step. Import them by name, e.g. `@manufact/sim-core`.

## Rules for sim-core

Runs must be reproducible: the same seed and command log must give the same state hash.

- Never use `Math.random`, `Date`, `performance`, `crypto`, timers or Node built-ins in
  `packages/sim-core/src`. Use the seeded PRNG (`Rng`, `Rng.stream(seed, name)`) and the sim
  clock. Biome enforces this through the sim-core override in `biome.json` and the GritQL plugin
  `biome/no-math-random.grit`; `test/determinism-guard.test.ts` pins down what those rules catch.
- Iterate entities in a stable order (by ID); don't rely on `Set`/`Map` insertion order of
  things created in nondeterministic order.
- All outside input (UI actions, fault injections, settings changes) enters as commands applied at
  tick boundaries, so it is recorded and replayable.

## Conventions

- TypeScript strict mode, ES modules, Biome formatting (tabs, single quotes, 140 columns).
- When a message between the page and the sim changes shape, raise `PROTOCOL_VERSION`
  (`packages/protocol/src/handshake.ts`), so a page and a sidecar from different builds refuse each other.
- Put tests next to the code as `*.test.ts`. Every workspace package needs at least one test
  (`test/workspace.test.ts` checks this). Fix the code, not the test, when a test fails.
- A new workspace package goes under `packages/`, `apps/` or `tools/`, is named
  `@manufact/<folder>`, is `private`, and is added to the root `tsconfig.json` references.
- Keep changes focused on one issue; reference it in the commit message (`Closes #N`).
- Don't commit build output, `node_modules` or `.env` files. No environment variables are needed;
  see `.env.example`.
- The pre-commit hook (`.githooks/pre-commit`) runs Biome on staged files and the type check.

<!-- eli5:begin -->
## ELI5 guides

This repository has generated `ELI5.md` files that explain, in plain language, how its parts
fit together. Each starts with an `<!-- eli5:generated commit=... -->` marker line.

When your work changes what a folder with an ELI5.md does, who uses it, or what it relies
on, update the guides before you finish:

1. Commit your code changes first. The eli5 skill won't run with uncommitted changes.
2. Run the eli5 skill in refresh mode: `/eli5 refresh`, or `/eli5:eli5 refresh` if it is
   installed as a plugin. If the skill isn't available, edit the affected ELI5.md by hand,
   keeping its structure and its marker line.
3. If you added a new subsystem, say so to the user; a full eli5 run may be worth it.

Never edit an ELI5.md that has no marker line unless asked: a person wrote it.
<!-- eli5:end -->
