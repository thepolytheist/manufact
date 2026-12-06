<!-- eli5:generated commit=369abdb -->
# Manufact

Manufact is a 3D emulator of an automated warehouse: robots carry shelf pods to pick stations
so orders can be filled, and you can watch, inspect and break things on purpose.

## Where it fits

The project is a pnpm monorepo. Today it has a deterministic simulation engine in which
orders arrive and are picked, packed and shipped while robots fetch pods, avoid each other and
recharge; a warehouse floor generator; a headless runner; and a placeholder 3D page. The worker
bridge, the 3D robots and fault behaviour arrive in later milestones (see `docs/roadmap.md`).

- [`packages/sim-core`](packages/sim-core/ELI5.md) is the engine. It owns the warehouse
  state and is the only place that changes it. Its [nav](packages/sim-core/src/nav/ELI5.md)
  folder plans collision-free routes, and its [order flow](packages/sim-core/src/orders/ELI5.md)
  takes orders from arrival to shipping.
- [`packages/layouts`](packages/layouts/ELI5.md) draws the warehouse floor and its one-way
  lanes. sim-core builds the world from it and plans routes along it.
- `packages/protocol` holds the message types the browser page and the simulation will
  exchange once the sim runs in a Web Worker.
- `tools/headless` runs the engine in Node for CI and benchmarks.
- `apps/web` is the browser page. For now it only draws an empty floor of the right size.

Data flows one way: a layout plus a seed become the starting state, then commands (user
input) change it tick by tick, and events report what happened.

## What's inside

- `packages/`: the libraries above. Each exports its TypeScript source directly; there is
  no per-package build step.
- `apps/web/`: Vite + React + React Three Fiber. `scene.ts` frames the camera so the whole
  floor fits on any screen shape.
- `tools/headless/`: `pnpm headless` prints a one-line JSON summary of a run (trips done,
  lowest battery seen, robots that ran flat, and metrics such as orders shipped, throughput
  and cycle time), ending in a state hash.
- `test/`: repo-wide checks. One makes sure every workspace package follows the naming,
  tsconfig and has-a-test rules. One runs the same simulated hour twice and compares hashes.
  Another pins down what the determinism lint rules catch. The rest drive the warehouse: a
  two-hour order run that ships orders and accounts for every unit of stock, a 5-hour charging
  run on a busy floor, and property tests that no two robots ever collide or stay stuck.
- `biome/`: a custom lint plugin (written in GritQL, Biome's pattern language) that bans
  `Math.random` in sim-core.
- `docs/`: the architecture and the milestone plan.
- `scripts/`: the one-off script that created the GitHub backlog, the ELI5 checker (copied
  from the eli5 project) and `selfcheck.sh`, which grades the repo with agent-ready after
  checking the download's SHA-256.
- `.github/workflows/ci.yml`: every check `pnpm verify` runs, plus a workflow audit. On `main`,
  once they all pass, it builds the web app and deploys it to GitHub Pages.

## Bridges

**UI ↔ simulation worker (`packages/protocol`):** the page sends commands; the worker will
answer with robot poses and entity changes (M4). The command shapes are defined in
sim-core and re-exported by protocol, which adds only `step`, a runner control that is
not recorded. `isCommand` is the check the worker will run on incoming messages before
they reach the sim.

## Gotchas

- Determinism is the central rule. The same seed and command log must give the same state
  hash, or replays and bug reports stop working. Lint rules enforce this in sim-core (see
  `biome.json`'s sim-core override); `test/determinism-guard.test.ts` checks the rules.
- `test/` uses Node APIs freely; only `packages/sim-core/src` is restricted.
