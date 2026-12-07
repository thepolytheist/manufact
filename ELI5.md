<!-- eli5:generated commit=151e9dc -->
# Manufact

Manufact is a 3D emulator of an automated warehouse: robots carry shelf pods to pick stations
so orders can be filled (or, on a pallet shipping floor, forklifts move pallets between docks,
depalletizers and palletizers), and you can watch, inspect and break things on purpose.

## Where it fits

The project is a pnpm monorepo. Today it has a deterministic simulation engine in which
orders arrive and are picked, packed and shipped while robots fetch pods, avoid each other and
recharge; a warehouse floor generator; a headless runner; and a 3D browser app that runs the
engine in a Web Worker (or, if you ask, in a separate local process) and lets you watch and
inspect it, and break things: robots, pods,
stations and items can fault, technicians walk out to fix them and a problem-solve desk sorts
out wrong totes. A settings panel changes the run, scenarios save to and load from files, and
a metrics dashboard charts the run and exports it as CSV. Every run is recorded: a scrubber
goes back to any moment, and a run saves as a replay file that plays back exactly, checked
against the state hashes it recorded. The same app also ships as a desktop program.

- [`packages/sim-core`](packages/sim-core/ELI5.md) is the engine. It owns the warehouse
  state and is the only place that changes it. Its [nav](packages/sim-core/src/nav/ELI5.md)
  folder plans collision-free routes, and its [order flow](packages/sim-core/src/orders/ELI5.md)
  takes orders from arrival to shipping. Its [faults](packages/sim-core/src/faults/ELI5.md)
  folder breaks things on request and gets them fixed, and its [facilities](packages/sim-core/src/facilities/ELI5.md)
  are the kinds of warehouse it can run.
- [`packages/layouts`](packages/layouts/ELI5.md) draws the warehouse floor and its one-way
  lanes. sim-core builds the world from it and plans routes along it.
- `packages/protocol` holds the messages the browser page and the simulation worker
  exchange, the helpers both sides use to read pose frames, and the **scenario**: the file
  format that describes a run (seed, floor, settings), its checks, and the built-in scenarios.
  The web app and the headless runner both build a run from a scenario the same way. It also
  holds the **replay** file format: a scenario, the commands applied, and hashes to check,
  and the **wire format** that carries messages over a socket instead of a worker.
- [`packages/runner`](packages/runner/ELI5.md) runs and records the engine for a page: pacing,
  snapshots, seek, replay files and the messages the page draws from.
- `tools/headless` runs the engine in Node for CI and benchmarks.
- `tools/sidecar` (`pnpm sidecar`) runs the same runner in its own process and serves the page
  over a local WebSocket; the page uses it when its URL has `?sim=ws://127.0.0.1:8787`.
- [`apps/web`](apps/web/ELI5.md) is the browser app: it hosts the runner in a Web Worker and
  draws the 3D scene and the control, inspector, orders and faults panels.
- [`apps/desktop`](apps/desktop/ELI5.md) wraps the built web app in a native window (Tauri),
  with the sidecar bundled, so Settings can switch between the two engines.

Data flows one way: a layout plus a seed become the starting state, then commands (user
input) change it tick by tick, and events report what happened.

## What's inside

- `packages/`: the libraries above. Each exports its TypeScript source directly; there is
  no per-package build step.
- `apps/web/`: Vite + React + React Three Fiber, with Zustand for UI state. See its guide.
- `tools/headless/`: `pnpm headless` prints a one-line JSON summary of a run (trips done,
  lowest battery seen, robots that ran flat, and metrics such as orders shipped, throughput,
  cycle time, open and resolved faults and their mean repair time), ending in a state hash.
  `--robots` and `--orders-per-hour` override the preset's settings, for the large-floor
  benchmark; `--scenario file.json` runs a scenario exported from the app instead, and
  `--replay file.json` plays a replay from the app, checks each recorded hash and exits with 1
  if the run doesn't reproduce.
- `e2e/` and `playwright.config.ts`: `pnpm e2e` builds the app and checks in Chromium, once
  with the Web Worker and once against a sidecar, that it
  loads, the sim clock runs, clicking a robot opens its inspector, a fault injected from it
  shows in the faults panel, settings apply and restart from the settings panel, a scenario
  exports and imports back, the metrics dashboard draws a chart and exports a CSV, the replay
  scrubber goes back in the run, and a replay exports and imports back verified.
- `test/`: repo-wide checks. One makes sure every workspace package follows the naming,
  tsconfig and has-a-test rules. One runs the same simulated hour twice and compares hashes.
  Its command log includes injected and resolved faults and background robot faults. Another
  pins down what the determinism lint rules catch. One saves each built-in scenario to text,
  reads it back and checks the run gives the same hash. One seeks through snapshots and checks
  each landing matches a straight run. The rest drive the warehouse: a
  two-hour order run that ships orders and accounts for every unit of stock, a 5-hour charging
  run on a busy floor, and property tests that no two robots ever collide or stay stuck, with
  and without faults.
- `biome/`: a custom lint plugin (written in GritQL, Biome's pattern language) that bans
  `Math.random` in sim-core.
- `docs/`: the architecture and the milestone plan.
- `scripts/`: the one-off script that created the GitHub backlog, the ELI5 checker (copied
  from the eli5 project) and `selfcheck.sh`, which grades the repo with agent-ready after
  checking the download's SHA-256.
- `.github/workflows/ci.yml`: every check `pnpm verify` runs, a workflow audit,
  and the browser smoke test as its own job. On `main`, once they all pass, it builds the web
  app and deploys it to GitHub Pages. `desktop.yml` builds the desktop installers on Linux,
  macOS and Windows, only when the app or what it's built from changes, on tags or by hand.

## Bridges

**UI ↔ simulation worker (`packages/protocol`):** the page sends commands; the worker
answers with pose frames about 30 times a second and, less often, order, station and fault
changes, technicians, dropped pods, metrics and new per-minute samples, the selected entity's
view, overlays, the run's current scenario, exported files and notices (a branch, a verified
or diverged replay). Every command is stamped with the run it was meant for, so one sent just
before a new load is dropped. Sim commands are defined in sim-core and re-exported by protocol,
which adds the runner controls (`load`, `loadReplay`, `step`, `seek`, `select`, `overlays`,
`export`) that steer the worker's loop and are not recorded. `isCommand` and
`isWorkerMessage` check messages on arrival. The [apps/web guide](apps/web/ELI5.md) has the
details.

**Page ↔ sidecar (a local WebSocket):** the same messages, packed by `encodeWire` into one
binary frame each: JSON, with every typed array (robot poses, overlay paths) cut out and
appended as raw bytes, then put back by `decodeWire`. The page wraps the socket in an object
that looks like a worker to the bridge, so nothing else in the app knows which engine it has.
First the two greet each other (`hello`, with the engine and protocol versions); a page and a
sidecar from different builds refuse each other before any run starts.

## Gotchas

- Determinism is the central rule. The same seed and command log must give the same state
  hash, or replays and bug reports stop working. Lint rules enforce this in sim-core (see
  `biome.json`'s sim-core override); `test/determinism-guard.test.ts` checks the rules.
- `test/` uses Node APIs freely; only `packages/sim-core/src` is restricted.
- Value ranges live in one place: sim-core's settings checks and layouts' floor checks. The
  scenario schema in protocol calls them rather than repeating the numbers, so the settings
  panel, the URL, imported files and the headless runner all refuse the same things with the
  same messages.
- The sidecar only listens on 127.0.0.1 and only accepts pages from this machine (or the
  desktop app), at most 8 at a time; the page only accepts a `ws://` address on this machine. It moves the engine
  out of the browser; it isn't faster.
- A replay only reproduces on the engine version that recorded it, so a replay from another
  version is refused (a scenario file from another version only gets a warning).
