# manufact

An automated warehouse emulator with scenarios and error injection.

Manufact simulates a tote-based goods-to-person fulfillment center in 3D:

- It generates orders from your settings: rate, lines per order, SKU popularity, priorities and cutoffs.
- Grid robots carry shelf pods to pick stations, where human or robotic pickers fill totes. The
  totes ride a conveyor to packing, where a scan checks them, and they ship on the next carrier.
- You can inspect any robot, pod, station, order or fault, with its event timeline.
- You can inject faults and watch the system recover. Robots can stall, lose localization or
  communication, slow down or have a battery fault. Pods can drop, stations can go down, robotic
  arms can fail a grasp, items can be mispicked, miscounted or mislabeled, and stock records can
  drift from what is on the shelf.
- A second kind of facility, a pallet shipping center, runs on the same engine: trucks bring
  pallets to inbound docks, forklifts take them to depalletizers, cases ride a conveyor to a case
  buffer and on to palletizers, and finished pallets are loaded onto outbound trailers.
- A congestion demo packs a floor with robots, leaves one or two cells free, and has one robot
  cross west to east while the rest cross north to south, to show how the path planner copes.
  It reports planning metrics: plan calls and failures by reason, waiting time, and trip time
  against an empty floor (`?facility=congestion`, or `pnpm headless --facility congestion`).
- You can change settings while it runs or restart with new ones. Scenarios save and load as JSON,
  and a dashboard charts throughput, cycle time, robot time and faults, with CSV export.
- Every run is recorded. You can scrub back in time, branch the run from any point, and export a
  replay file that reproduces it exactly, checked against state hashes.

Try it at **https://thepolytheist.github.io/manufact/**. It runs entirely in your browser.

## Status

Milestones M0–M9 are built.

| Milestone               | What it added                                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| M0 Foundation           | The monorepo, CI with an agent-readiness gate, and a GitHub Pages deploy.                                                  |
| M1 Sim core             | A deterministic engine: fixed-step clock, seeded randomness, entity store, event log, commands and the headless runner.    |
| M2 Movement             | A one-way grid, cooperative space-time path planning, deadlock recovery, kinematics, batteries and charging.               |
| M3 Orders               | Order generation, slotting, release and allocation, human and robotic picking, conveyor, pack scans, shipping and metrics. |
| M4 3D and inspection    | The worker bridge, the 3D scene, cameras, the inspector, the orders table, and path and reservation overlays.              |
| M5 Faults               | Twelve fault types with detection and recovery: technicians, a problem-solve desk, re-picks and cycle counts.              |
| M6 Settings and metrics | The settings panel, scenario files and presets, the metrics dashboard and CSV export.                                      |
| M7 Replay               | Snapshots, seek and branching, and replay files verified tick for tick, in the app and headless.                           |
| M8 Desktop              | A desktop app (Tauri) and a sidecar that runs the simulation in its own process.                                           |
| M9 Pallet shipping      | Facility modules, and a second facility: a pallet cross-dock with docks, a conveyor, a case buffer and forklifts.          |

The [roadmap](docs/roadmap.md) lists every issue. They are tracked as
[GitHub milestones](https://github.com/thepolytheist/manufact/milestones) and
[issues](https://github.com/thepolytheist/manufact/issues).

## Setup

Requires Node 22 (see `.nvmrc`) and pnpm 10.

```bash
corepack enable       # provides the pnpm version pinned in package.json
pnpm install          # install dependencies and enable the pre-commit hook
pnpm dev              # start the web app at http://localhost:5173
```

## Development

```bash
pnpm test             # run all tests
pnpm typecheck        # type-check every workspace
pnpm lint             # Biome lint and format check
pnpm build            # production build of the web app
pnpm verify           # everything CI runs
pnpm e2e              # build, then the browser smoke tests (needs Chromium)
```

### Without a browser

The headless runner runs the simulation in Node and prints a one-line JSON summary that ends in a
state hash. The same seed and commands always give the same hash.

```bash
pnpm headless --preset small --hours 1 --seed 42
pnpm headless --scenario my-scenario.json --hours 1   # a scenario file saved from the app
pnpm headless --replay my-replay.json                 # a replay file; exits 1 if its hashes don't match
```

### The sidecar

The sidecar runs the same simulation in its own process. The page talks to it over a local
WebSocket instead of its Web Worker, and nothing else in the app changes.

```bash
pnpm sidecar                                  # serves ws://127.0.0.1:8787
# then open http://localhost:5173/?sim=ws://127.0.0.1:8787
```

It only listens on 127.0.0.1, and it only accepts pages served from localhost (add others with
`--allow-origin`). It moves the simulation out of the browser. It isn't a faster engine: on a
200-robot floor it runs at about the same speed as the Web Worker, or a little slower.

### The desktop app

The desktop app is the web app in a native window (Tauri), with the sidecar bundled. Settings
lets you choose which engine runs the simulation. Nothing is loaded from the network.

```bash
pnpm desktop:dev      # run it against the dev server
pnpm desktop:build    # build installers into apps/desktop/src-tauri/target/release/bundle
```

Building it needs [Rust](https://rustup.rs), [Bun](https://bun.sh) (to compile the sidecar) and
the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS. On Linux that means
the WebKitGTK 4.1 development packages. `pnpm verify` needs none of them.

CI builds unsigned installers for macOS, Windows and Linux (the Desktop workflow). It runs on pull
requests that touch the app, on `v*` tags and on demand, and keeps the installers as workflow
artifacts. They aren't signed, so macOS and Windows will warn before opening them.

No environment variables are needed (see `.env.example`). Contributor and agent instructions
are in [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

## Docs

- [Architecture](docs/architecture.md), with an "As built" section for each milestone.
- [Roadmap](docs/roadmap.md): milestones M0–M9 and their issues.
- `ELI5.md` guides next to the main folders explain in plain language how the parts fit together.
  Start with the [root guide](ELI5.md).
