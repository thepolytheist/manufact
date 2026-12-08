# Roadmap

Milestones and issues for Manufact, tracked on GitHub as milestones and issues #1–#56.
`scripts/create_backlog.py` created them; don't rerun it on this repository, because it would make duplicates. Architecture: [architecture.md](architecture.md).

**Status:** M0–M9 are built. The checkboxes below are each issue's original
acceptance criteria, left as written; the closed issues and the "As built" sections of the architecture doc
record what was delivered.

## M0: Foundation & agent readiness

Monorepo scaffold, tooling, CI, agent instructions; agent-ready grade A gate.

- **Scaffold pnpm monorepo** (infra, agent-ready): Create the workspace layout from the architecture: `packages/{sim-core,protocol,layouts}`, `apps/web`, `tools/headless`. TypeScript project references, Biome for lint/format, Vitest.
  - [ ] `pnpm install` works from a clean clone
  - [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` exist at the root and pass
  - [ ] Node pinned via `.nvmrc` and `packageManager`; `pnpm-lock.yaml` committed
  - [ ] At least one real test per package
- **Agent instructions and contributor docs** (docs, agent-ready): Add `AGENTS.md` (canonical) with install/dev/test/typecheck/lint commands, repo map, sim-core determinism rules and branch/PR conventions; `CLAUDE.md` pointing to it; `CONTRIBUTING.md`; `.env.example`; README setup section.
  - [ ] `AGENTS.md` > 300 chars, < 40 KB, names the build and test commands
  - [ ] README has a Setup section
  - [ ] `.env.example` committed (documents that no variables are required yet)
- **Pre-commit hook** (infra, agent-ready): Add `.githooks/pre-commit` running Biome on staged files and a typecheck; enable it with a `prepare` script setting `core.hooksPath`.
  - [ ] Hook installed automatically on `pnpm install`
  - [ ] A lint error blocks the commit
- **CI workflow with agent-ready gate** (infra, agent-ready): GitHub Actions: install (frozen lockfile), lint, typecheck, test, build, then run the agent-ready release tarball with `--min-grade A`.
  - [ ] CI runs on push and PR
  - [ ] agent-ready reports grade >= A on the default branch
  - [ ] Failing tests fail the run
- **PR/issue templates and dependabot** (infra, agent-ready): Add `.github/pull_request_template.md`, issue templates (bug, feature), `CODEOWNERS` and `dependabot.yml` (npm + GitHub Actions).
  - [ ] Templates appear when opening issues/PRs
  - [ ] Dependabot config validates
- **Architecture document** (docs): Write `docs/architecture.md` describing packages, sim loop, systems order, worker protocol, rendering approach, fault model, replay and extensibility.
  - [ ] Linked from README and AGENTS.md
- **Deploy web app to GitHub Pages** (infra): Workflow that builds `apps/web` and publishes to Pages on pushes to the default branch.
  - [ ] Pages URL serves the app
  - [ ] Vite `base` configured for the repo path

## M1: Sim core skeleton

Deterministic engine foundations and headless runner.

- **Fixed-step clock and seeded PRNG** (sim-core): Sim clock with fixed timestep (default 100 ms), speed multiplier, pause and single-step. Seeded PRNG (pcg32 or similar) with named sub-streams. Biome/lint rule (or test) banning `Math.random` and `Date` in sim-core.
  - [ ] Same seed gives the same random sequence
  - [ ] Stepping N ticks advances sim time exactly N * dt
  - [ ] Banned APIs are flagged
- **Entity store and domain model** (sim-core): ECS-lite store with stable, ordered ID iteration. Types for Robot, Pod (faces/bins), Slot, SKU, InventoryRecord, Order/OrderLine, Tote, Station (pick/pack/ship/exception), Charger, Fault.
  - [ ] State is fully serializable to JSON and back
  - [ ] Iteration order is deterministic
- **Event bus and event log** (sim-core): Typed domain events (OrderCreated, PodAssigned, RobotArrived, ItemPicked, FaultInjected, OrderShipped, ...) emitted by systems, recorded in an append-only log, queryable per entity.
  - [ ] Events carry tick and entity references
  - [ ] Per-entity timeline query works
- **Command intake** (sim-core): UI/user commands (settings change, fault injection, pause, speed) are queued and applied at tick boundaries, and recorded so runs are replayable.
  - [ ] Commands applied at a deterministic tick
  - [ ] Command log is serializable
- **Layout model and tote G2P layout generator** (sim-core): Grid layout model with zones (storage, highway, station queue, charger, pack/ship). Generator parameterized by size, pod density, number of stations/chargers; presets (small, medium, large).
  - [ ] Generated layouts are valid (every pod cell reachable, stations connected)
  - [ ] Presets load in tests
- **Headless runner and determinism test** (sim-core, infra): `tools/headless` CLI: run a scenario for N sim-hours and print metrics/state hash. Test: same seed + command log gives identical state hash across runs.
  - [ ] `pnpm headless --preset small --hours 1` runs
  - [ ] Determinism test in CI
- **First ELI5 run and upkeep block** (docs): Run the eli5 skill on the repo once M1 code is committed, and add the eli5 upkeep block to `AGENTS.md`.
  - [ ] Generated `ELI5.md` files for root and main subsystems
  - [ ] `AGENTS.md` has exactly one `<!-- eli5:begin -->` block
  - [ ] eli5 `check.sh --eli5-only .` passes, ideally as a CI step

## M2: Movement & orchestration

Robots move pods around the grid without collisions.

- **Grid graph with one-way highways** (orchestration): Build the navigation graph from the layout: storage cells, highway lanes with direction, station queue lanes, charger cells.
  - [ ] Graph respects lane directions
  - [ ] Unit tests on small hand-built layouts
- _*Cooperative A* with reservation table_* (orchestration): Space-time A* over the grid graph with a reservation table (cells and edges over time), behind a `PathPlanner` interface. Includes deadlock detection and replanning.
  - [ ] No two robots occupy the same cell or swap across an edge in the same tick
  - [ ] Deadlocks detected and resolved by replanning/yielding
- **Robot kinematics and battery model** (sim-core): Per-robot params: max speed, acceleration, turn time, lift/lower time. Battery drain per distance/lift; idle drain.
  - [ ] Travel times match kinematic model in tests
  - [ ] Battery decreases with work
- **Task model and greedy allocator** (orchestration): Task types (fetch pod -> station queue -> return pod, charge, rescue) and a `TaskAllocator` strategy interface with a greedy nearest-idle implementation.
  - [ ] Allocator swappable via interface
  - [ ] Idle robots pick up tasks
- **Charging behavior** (orchestration): Robots below a threshold battery finish or hand off their task and go to a free charger; configurable thresholds.
  - [ ] No robot runs out of battery in a 4 sim-hour headless run with default settings
- **Planner property tests** (orchestration, sim-core): Randomized tests over many seeds and layouts asserting collision-freedom and progress (no permanent deadlock).
  - [ ] Runs in CI under a time budget
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M3: Orders & fulfillment

Orders are generated, picked, packed and shipped.

- **Order generator** (sim-core): Poisson arrivals at a configurable rate, lines-per-order distribution, Pareto SKU popularity, priorities and cutoff times.
  - [ ] Generated distributions match settings statistically in tests
- **Inventory and slotting** (sim-core): SKU catalog, pod bins, initial slotting (popular SKUs spread across pods), inventory records with system vs physical quantity.
  - [ ] Every SKU is stocked somewhere
  - [ ] Inventory decrements on pick
- **WMS: release, allocation, pod selection, station assignment** (orchestration): Release orders, allocate inventory to lines, choose pods to minimize trips (batch lines across orders at a station), assign stations and totes.
  - [ ] Orders progress pending -> allocated -> picking
  - [ ] Pod reuse across orders at the same station is observable in metrics
- **Pick stations: human or robotic arm per station** (sim-core): Station config per station: human picker (pick time distribution, error rate) or robotic arm (cycle time, grasp-failure rate). Queue of arriving pods.
  - [ ] Both station types work in the same run
  - [ ] Picks emit ItemPicked events
- **Tote flow: pack verify and ship; order lifecycle** (sim-core): Totes move to pack, items are barcode-verified against the order, orders ship. Full lifecycle states including `exception`.
  - [ ] Orders reach `shipped` in a headless run
  - [ ] Lifecycle transitions are evented
- **Metrics system** (sim-core): Rolling throughput (lines/h, orders/h), order cycle time, robot utilization, station idle time, fault MTTR.
  - [ ] Headless runner prints the metrics summary
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M4: 3D visualization & inspection

The warehouse in the browser; inspect robots and orders.

- **Worker bridge and protocol** (ui): Run sim-core in a Web Worker. Typed commands UI->worker; transferable Float32Array pose frames at ~20-30 Hz; low-frequency entity diffs and metrics.
  - [ ] Main thread stays responsive with 200 robots
  - [ ] Protocol types shared from `packages/protocol`
- **R3F scene with instanced robots and pods** (ui): Floor grid and zone colors, InstancedMesh for robots and pods, simple low-poly models, interpolation between frames.
  - [ ] 60 fps target with 200 robots on a mid-range laptop
  - [ ] Lifted pods move with robots
- **Cameras and control bar** (ui): Orbit and top-down cameras, follow-robot mode; play/pause/step, speed, sim clock display.
  - [ ] Controls map to worker commands
- **Selection and inspector panel** (ui): Raycast selection of robots, pods and stations; inspector shows state, task, path, battery and the entity's event timeline.
  - [ ] Clicking a robot opens its inspector
  - [ ] Inspector updates live
- **Orders table and order detail** (ui): Virtualized orders table with status filters; order detail with lines, pods, robots, station and timeline; highlight involved entities in 3D.
  - [ ] Filtering by status works on thousands of orders
- **Path and reservation overlays** (ui): Toggleable overlays for planned paths and a reservation heatmap.
  - [ ] Overlays toggle without frame drops
- **Playwright smoke test** (ui, infra): E2E: app loads, sim runs, selecting a robot opens the inspector.
  - [ ] Runs in CI
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M5: Fault injection & recovery

Inject faults and watch the system detect and recover.

- **Fault framework** (faults, sim-core): Fault catalog, manual and scheduled injection, probabilistic background faults, detection, exception states and recovery workflows. Faults are commands so they replay.
  - [ ] Fault lifecycle (injected -> detected -> recovering -> resolved) evented
  - [ ] MTTR computed
- **Robot faults and rescue** (faults, orchestration): Stall/motor failure, localization loss, slow robot, battery fault, comms loss. Other robots reroute; a rescue task clears the robot.
  - [ ] Traffic routes around a dead robot
  - [ ] Rescued robot's task is reassigned
- **Physical faults: dropped pod and station down** (faults): Dropped pod blocks cells until cleared; station down reroutes queued pods to other stations.
  - [ ] Blocked cells removed from planning while blocked
- **Item faults and exception handling** (faults): Mispick, wrong quantity, mislabeled item (label != SKU, caught at pack-verify scan), inventory discrepancy triggering cycle count. Exception station re-pick flow.
  - [ ] Mislabeled item routes the order to exception and it is eventually re-picked
  - [ ] Cycle count corrects inventory
- **Fault UI** (faults, ui): Inject-fault menu in the inspector (context-specific faults), global fault panel with active/resolved faults, fault markers in the scene.
  - [ ] Every catalog fault is injectable from the UI
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M6: Settings, scenarios & metrics UI

Configure runs, save them, and analyze results.

- **Scenario schema and settings panel** (ui): zod schema for scenarios (layout, fleet, robot params, stations, order profile, fault probabilities, seed); settings panel bound to it.
  - [ ] Invalid values rejected with messages
  - [ ] Settings changes apply as commands
- **Scenario save/load and presets** (ui, sim-core): Export/import scenario JSON; built-in presets.
  - [ ] Round-trip export/import gives an identical run
- **Metrics dashboard and CSV export** (ui): Live charts for throughput, cycle time, utilization, faults; CSV export of metric time series and orders.
  - [ ] CSV opens cleanly in a spreadsheet
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M7: Replay

Record runs and scrub through them.

- **Command log recording and periodic snapshots** (sim-core): Record seed + command log; snapshot state every K sim-minutes.
  - [ ] Memory use bounded for multi-hour runs
- **Seek and replay scrubber** (sim-core, ui): Seek by loading the nearest snapshot and re-simulating; scrubber UI on the control bar.
  - [ ] Seeking to a tick gives the same state hash as a straight run
- **Replay bundle export/import** (ui): Export `scenario.json` + `commands.jsonl` (+ optional snapshots) and load them back.
  - [ ] Imported replay reproduces the original run
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M8: Desktop executable (stretch)

Local app build.

- **Tauri desktop shell** (stretch, infra): Wrap the web build in Tauri; packaging for macOS, Windows, Linux via CI artifacts.
  - [ ] App launches and runs a scenario offline
- **Optional native-side sim sidecar** (stretch, sim-core): Run sim-core in a Node/Bun sidecar over the same protocol for larger fleets.
  - [ ] UI works unchanged against the sidecar
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## M9: Box/pallet shipping facility

Second facility type.

- **FacilityModule abstraction** (sim-core): Refactor tote G2P into a `FacilityModule` (layout generator, entity types, systems, render components).
  - [ ] Tote G2P works unchanged through the module interface
- **Pallet shipping center module**: Inbound docks, depalletizing, conveyors/sortation, palletizing, AGVs/forklifts, outbound docks.
  - [ ] Headless run ships pallets end to end
- **Refresh ELI5 guides** (docs): Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.
  - [ ] Code for this milestone is committed before the run
  - [ ] `/eli5 refresh` run; new subsystems from this milestone considered for new guides
  - [ ] eli5 `scripts/check.sh --eli5-only .` passes

## Spin-off: congestion pathfinding demo

A third facility, `congestion`, for watching the planner in extreme congestion (see docs/architecture.md, "Congestion demo").

- [x] A floor packed with robots and one or two free cells; a primary robot crossing west–east, the rest north–south between chargers
- [x] Planning metrics: plan calls, success, failure reasons, nodes expanded, waiting, stuck robots and deadlocks, trip time against free-flow time, the primary robot's trips; wall-clock planner time in headless
- [ ] Planner work to make the packed floor flow (recovery that can move busy robots, goals held by robots about to leave): not started; the demo measures the planner as it is
