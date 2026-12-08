# Manufact architecture

Manufact is a 3D emulator of an automated warehouse. It generates orders from user settings, orchestrates robots to fulfill them, lets users inspect robots and orders, and lets them inject faults. It runs as a static web page, with a desktop build as a stretch goal.

## Key decisions

- **Facility:** tote-based goods-to-person fulfillment first. Grid drive units lift shelf pods and bring them to pick stations. Box/pallet shipping is a later facility module.
- **Runtime:** the simulation runs in the browser in a Web Worker. There is no backend.
- **Stack:** TypeScript end to end. React + React Three Fiber (Three.js) for the UI, Zustand for UI state, Vite for builds, Tauri for the desktop build.
- **Fidelity:** graph/grid kinematics with space-time reservations. No physics engine, so runs stay deterministic and scale to hundreds of robots.
- **Pickers:** configurable per station, either a simulated human or a robotic arm.
- **Persistence:** JSON scenarios, event-log replay, CSV metrics export.

The milestone plan is in [roadmap.md](roadmap.md).

### Repo layout (pnpm workspaces)

```
packages/
  sim-core/     pure TS, deterministic, no DOM: domain model, systems, event log
  protocol/     worker⇄UI message types, snapshot encoding, scenario JSON schema (zod)
  layouts/      facility generators (tote-g2p now, pallet later) + presets
apps/
  web/          Vite + React + R3F + Zustand; spawns the sim worker
  desktop/      Tauri shell around apps/web build (stretch)
tools/
  headless/     Node CLI: run a scenario N sim-hours, dump metrics (benchmarks/CI)
```

### Simulation core (`packages/sim-core`)

- **Clock:** fixed timestep (e.g. 100 ms of sim time per tick) that is separate from wall time. A speed multiplier sets how many ticks run per real second. Supports pause and single-step.
- **Determinism:** a seeded PRNG (xoshiro128** with named sub-streams), an ordered entity iteration, and no `Date`/`Math.random` calls. Biome rules (restricted globals and imports plus a GritQL plugin) ban those calls in sim-core. Same seed plus the same command log gives the same state hash.
- **State:** an ECS-lite store, i.e. typed maps keyed by entity ID, holding the core entity types:
  - Robot
  - Pod (with faces and bins)
  - Bin/Slot
  - SKU
  - InventoryRecord
  - Order and OrderLine
  - Tote
  - Station (pick, pack, or ship)
  - Charger
  - Fault
  - Task (fetch pod, charge, park, yield)
  - Technician (walks out to repair faults; added in M5 instead of a robot rescue task)
- **Domain events:** each system emits typed events such as `OrderCreated`, `PodAssigned`, `RobotArrived`, `ItemPicked`, `FaultInjected`, and `OrderShipped`. The event log is the source of truth for the inspector timelines, metrics, and replay.
- **Systems,** run in a fixed order each tick:
  1. `CommandIntake`: applies UI commands (settings changes, fault injections, pause, and so on) at tick boundaries so they are recorded and replayable.
  2. `OrderGenerator`: generates orders as a Poisson process at a configurable rate, with a lines-per-order distribution, Pareto SKU popularity, priorities, and cutoff times.
  3. `WMS / Orchestrator`: releases orders, allocates inventory to lines, chooses pods (to minimize pod trips and batch lines across orders), and assigns stations.
  4. `TaskAllocator`: assigns robots to tasks (fetch pod → queue at station → return pod; charge; rescue). Starts with greedy nearest-idle, behind a strategy interface so Hungarian or auction allocation can be swapped in.
  5. `PathPlanner`: runs cooperative A* over the grid graph with a space-time reservation table and one-way highways. Handles deadlock detection and replanning. Its interface allows a later swap to a different multi-agent path-finding planner.
  6. `Motion`: applies per-robot kinematics (max speed, acceleration, 90° turn time, lift/lower time) and battery drain.
  7. `Stations`: models the pick process. Human pickers have a pick time distribution and an error rate. Robotic arms have a cycle time, grasp-failure rate, and their own faults. Totes go to pack verification, then shipping.
  8. `Charging`: sends robots to chargers when their battery drops below a threshold.
  9. `FaultEngine`: holds scheduled and probabilistic faults, applies them, and drives recovery workflows.
  10. `Metrics`: rolling throughput (lines/hr and orders/hr), order cycle time, robot utilization, station idle time, and fault MTTR.

  **As built in M3** (`packages/sim-core/src/systems/index.ts`): command intake runs at the tick boundary, then each tick runs:
  1. the order generator;
  2. the WMS (release, stock booking, pod trips);
  3. the charging policy;
  4. allocation;
  5. task progress;
  6. picking at stations;
  7. path planning;
  8. deadlock recovery;
  9. motion;
  10. charging energy;
  11. conveyor, packing and shipping;
  12. restocking (a placeholder until inbound in M9);
  13. metrics.

  Choices made in M2:
  - **Lanes:** the layout gives each cell its allowed exit directions. The highway ring runs counter-clockwise, inner lanes alternate, and each station is a U-turn.
  - **Planning:** planning uses safe-interval A* (cooperative A* over cell, heading and free time window). Moves are turns and straight runs timed by a trapezoidal speed profile.
  - **Collision safety:** a cell is held from the moment a robot leaves the previous cell's centre until it reaches the next one. Every plan ends where the robot can rest. Together, these guarantee that no two plans conflict.
  - **Idle robots** park on storage cells that are no pod's home, so highways only ever hold moving robots.
  - **Finished tasks** leave the task table. Their history stays in the event log.

  Choices made in M3:
  - **Order lifecycle:** pending → allocated → picking → packing → shipped, or exception after a failed pack scan. Every change is an `OrderStatusChanged` event.
  - **Batching:** a pick station works on `slotsPerStation` orders at once (its put wall). A pod trip takes on every pick for its pod at its station until it leaves, so one visit serves several orders; the WMS steers orders and stock bookings towards pods already bound for a station.
  - **Stock:** the inventory record is the system's view and the bin is the physical truth. Picking records the booked units; a miscount or failed grasp only changes the tote and the bin, and the pack scan catches it. Recovery is M5.
  - **Pack and ship** are modelled as a conveyor delay, a queue of pack stations and carrier departures; robots never drive there.
  - **Exact arithmetic:** order and service-time draws use only + − × ÷ and √, so the SKU popularity skew is a multiple of 0.5.
  - **Metrics** are running totals in the state, so they survive save and restore.
- **Fault catalog (v1):**
  - Robot stall/motor failure
  - Localization loss (robot off-grid, needs rescue)
  - Slow robot
  - Battery fault
  - Dropped pod (blocks cells)
  - Comms loss (robot stops accepting tasks)
  - Station down
  - Robotic arm grasp failure
  - Mispick (wrong SKU)
  - Wrong quantity
  - Mislabeled item (label ≠ SKU, so the barcode scan at pack verify mismatches)
  - Inventory discrepancy (system qty ≠ physical, which triggers a cycle count)

  Each fault has detection logic, a resulting exception state on the order or robot, and an automatic or manual recovery path. Examples: rerouting around a dead robot, dispatching a rescue, sending an order to the exception station, re-picking.
  **As built in M5** (`packages/sim-core/src/faults/`): a `faults` system runs right after the order generator and before the WMS, so a station that just went down gets no new orders.
  - **Lifecycle:** `scheduled → active → detected → recovering → resolved`, with `FaultInjected`, `FaultDetected`, `FaultRecovering` and `FaultResolved` events. Resolved faults stay in the table; MTTR is the mean of resolved minus start tick, which `metricsSummary` reports in minutes rounded to one decimal place, leaving out cancelled faults (ended before anyone noticed them, which stay in the table too). `injectFault` takes an optional `atTick`, and `resolveFault` ends a fault at once.
  - **Handlers:** each type implements `problem`, `apply`, `detect`, `onDetected`, `recoveryMs`, `recover` and `site` hooks; `FAULT_CATALOG` says what it hits, whether it needs a technician and its repair time.
  - **Technicians** (a `technician` table, 2 by default, based at pack/ship) walk Manhattan distance at 1.2 m/s, off the robots' grid, to the oldest detected fault that needs one.
  - **Robot faults:** stall, localization loss and comms loss take hold at the robot's next rest (or where a flat battery already stopped it). A plan's last cell is already held with no end, so a stopped robot is an obstacle nobody's plan runs into. Slow robot and battery fault act at once, even while the robot is moving: it plans at 40 % speed, or its battery drains 8× faster. They are noticed at its next rest after the detection delay. A flat battery becomes a battery fault.
  - **Dropped pods** become an endless hold on their cell from the drop: plans made before it may still cross the cell, and no plan made after it enters. The trip waits until a technician carries the pod home. **A station that is down** hands its open orders, oldest first, to the working pick stations with the most free put-wall slots, as far as they have room; pod trips follow their orders, and the rest wait for the repair. A grasp failure is the technician's to end, even if its order ships first.
  - **Item faults** queue on a station and spoil its next pick. The pack scan catches them and sends the tote to a **problem-solve desk** (an `exception` station): wrong units are written off, and a tote still short is held while the order goes back to `pending` (priority 1) and only the missing units are picked; the re-pick tote is merged into the held one and scanned again. **Inventory discrepancy** is noticed when a pick finds a bin short, and fixed by a cycle count of the pod.
  - **Background rates** (`robotFaultsPerHour`, `podDropsPerHour`, `stationFaultsPerHour`, `mislabelRate`) are 0 by default and draw from their own `'faults'` stream only when above 0, so a run with faults off draws the same numbers as before.
- **Snapshots:** the full state is serializable (structured clone or JSON) every N ticks for replay seeking and save/load.

### Worker ⇄ UI bridge (`packages/protocol`)

- **UI → worker:** a typed command channel (`setSpeed`, `pause`, `updateSettings`, `injectFault`, `queryEntity`, `seek`, `loadScenario`).
- **Worker → UI, high frequency:** at about 20–30 Hz, a transferable `Float32Array` frame with robot and pod poses and state codes.
- **Worker → UI, low frequency:** diffs of orders, stations, and faults, plus a metrics summary.
- The UI interpolates poses between frames so rendering stays at 60 fps regardless of sim tick rate.

**As built in M4** (`packages/protocol`, `apps/web/src/worker`, `apps/web/src/state`):

- **Commands:** the page sends sim commands (`pause`, `resume`, `setSpeed`, `updateSettings`, `injectFault`), which the sim records, and runner commands (`load {scenario}`, `step`, `select`, `overlays`), which only steer the worker's loop. Seeking arrives with replay in M7.
- **Messages from the worker:** `ready` after each load (layout, scenario, fixed entities); `frame` every 33 ms (clock plus 8 floats per robot: id, x, z, heading, lift, state code, battery, carried pod); `diff` every 250 ms (orders touched by new events, station views, metrics); `inspect` every 250 ms while something is selected (its view and last 100 timeline events); `overlay` every 500 ms while paths or heat is on; `error` when the sim throws or refuses a command.
- **Pacing:** the runner owes ticks for wall time × speed and runs them one at a time within a 25 ms budget per loop. Past the budget it drops the backlog, so a floor too busy for the asked speed runs as fast as it can and the frame reports the speed reached. Gaps over 250 ms (a backgrounded tab) aren't caught up.
- **Poses between ticks:** sim-core's `robotPose` reads a robot's plan at a fractional tick. It only reads the state, so determinism is untouched. The page draws one frame interval behind and blends the two newest frames.
- **Scenario:** in M4, the run came from the URL (`preset`, `seed`, `robots`, `ordersPerHour`, `speed`), with a floor picker that rewrote it; M6 replaced this with the full scenario (below).
- **Planner prune:** before a search, the planner checks with a plain BFS whether the goal is reachable at all past robots that will be resting in the way by the time this one could arrive, and skips searches that can't succeed. Plans and hashes are unchanged; the large preset with 200 robots and 1000 orders/h went from 451 s to 86 s for 30 sim-minutes (`pnpm headless --preset large --robots 200 --orders-per-hour 1000 --hours 0.5`).

### Web app (`apps/web`)

- **3D scene (R3F):**
  - Floor grid, with zones color-coded (storage, highways, stations, chargers)
  - `InstancedMesh` for robots and pods, so the scene scales to hundreds of robots
  - Simple low-poly models
  - Path overlays and reservation heatmap toggles
  - Fault markers
  - Orbit and top-down cameras, plus follow-robot mode
- **Selection and inspection:** click (raycast on instances) to select robots, pods, or stations. The inspector panel shows state, current task, path, battery, an event timeline, and an inject-fault menu.
- **Orders view:** a virtualized table with filters by status (pending, allocated, picking, packing, shipped, exception). The order detail shows its lines, assigned pods, robots and stations, and a timeline. Highlighting an order shows the involved robots and pods in 3D.
- **Control bar:** play/pause/step, speed, sim clock, and a replay scrubber.
- **Settings panel:** order profile, fleet size, robot params, station config (human/arm, count), layout preset/size, fault probabilities, and seed.
- **Metrics dashboard:** live charts (throughput, cycle time, utilization) and CSV export.
- **State:** Zustand stores fed by worker messages. The 3D layer reads pose buffers directly through refs, not React state, to avoid re-renders.

**As built in M4:** floor tiles, pods, robots and selection rings are instanced meshes; stations, chargers and the pack/ship area are plain meshes. Clicks resolve an instance to an entity and send `select`. The inspector covers robots, pods, stations, chargers and orders; the orders table is a hand-rolled virtualized list (fixed row height) with status chips. Path overlays are one preallocated `LineSegments` buffer, and the heat overlay tints the floor's instance colours by reservation holds over the next 30 sim-seconds. The replay scrubber arrives in M7, the settings panel and dashboard in M6. A Playwright smoke test (`pnpm e2e`) runs in CI as its own job.

**As built in M5:** the inspector lists an entity's faults with "Resolve now" and an inject menu covering every catalog fault the entity can take (unavailable ones are greyed out with the reason); a fault is itself inspectable. A collapsible faults panel lists open and recently resolved faults with the MTTR. The scene marks faulted things with red rings and posts, draws dropped pods where they fell and walks technicians to their jobs. Diffs carry changed faults, technicians and dropped pods.

**As built in M6:**

- **Scenario** (`packages/protocol/src/scenario.ts`, zod 4): `{format: 'manufact-scenario', version: 1, name?, engine?, seed, tickMs, speed, floor: {preset?, width, depth, cellSize, podDensity, stations, chargers}, settings}`. The floor is the generator's options, so any size is allowed within `FLOOR_LIMITS`; a preset is only a starting point. Field checks call sim-core's and layouts' own problem functions, so ranges are defined once. A whole-scenario check then runs the floor, cross-setting (charge target over threshold, rates over one per tick) and seeding checks (robots against parking spots, SKUs against bins). Messages name the path, e.g. `settings.robots: …`. `parseScenario` accepts an object or JSON text; `simOptions` builds the `createSim` options, caching the generated floor. The web app's URL, settings panel and file import and `pnpm headless --scenario` all go through it.
- **Built-in scenarios** (`presets.ts`): small, medium, large-floor benchmark, robotic arms, faults on and peak demand, each tuned to keep up with its orders except the benchmark, which is there to load the sim. Export writes the current scenario as JSON with `engine: ENGINE_VERSION`; import warns if the engine differs. `test/scenario.test.ts` checks a round trip through text gives the same hash for every built-in scenario.
- **Settings panel:** a draft of the scenario, checked field by field. Runtime settings apply now as one `updateSettings` command (recorded, so a replay repeats them); the floor, seed and start-only settings restart the run. The runner folds the applied `updateSettings` and `setSpeed` commands into the scenario it reports, so the panel, the URL and an export follow the running state.
- **Metrics over time:** sim-core appends a sample of cumulative counters to `metrics.series` each sim minute, capped at 10,080 samples (7 days). `ENGINE_VERSION` is 0.5.0. Diffs carry the new samples and order counts per status; the page keeps at most 5,000 orders (open ones always) and says when it has dropped some. The large-floor benchmark runs within 3 % of M5's time.
- **Dashboard:** headline tiles plus five SVG charts (throughput, cycle time per 10 minutes with the longest as a band, robot time shares, open orders, faults active) over 1 h, 4 h or the whole run, drawn with no chart library; series colours are checked for colour-blind separation on the panel surface.
- **CSV:** the worker answers an `export` command with RFC 4180 text (UTF-8 BOM, CRLF, plain decimals, elapsed `h:mm:ss`): one row per minute for metrics, one per order for orders, both from the sim state.

### Replay

The replay log is the command log plus the seed, with a snapshot every K sim-minutes. To seek, the worker loads the nearest earlier snapshot and re-simulates forward. As built, an exported replay is one JSON file; see below.

**As built in M7:**

- **Restoring** (`packages/sim-core`): `restoreSim(state, {layout, replay, events, nextEventSeq, retainEvents})` builds a `Sim` from a saved `SimState` through the same core as `createSim`. A saved state leaves out the floor, which never changes. It refuses a state from another `ENGINE_VERSION` (now 0.8.0), and its `replay` must carry on from the state's command count and tick. `sim.endReplay()` drops the records not yet applied and returns them. `test/seek.test.ts` checks that restoring a snapshot and replaying to any tick gives the same hash as a straight run.
- **Bounded memory:** the event log can keep only the newest events (`retainEvents`; sequence numbers stay absolute, and `firstSeq` is the oldest kept). The runtime setting `keepShippedOrders` (default 20,000) makes the metrics system forget the oldest shipped orders each sim minute; totals are counters, so the figures don't change. The worker keeps 50,000 events; headless keeps every event. Event retention never changes the state (each tick's metrics come from the events it emitted, not from the log), so it never changes a hash. Shipped-order retention applies in every run, headless included: past `keepShippedOrders`, dropping the oldest shipped orders changes the state and so the hash.
- **Recording** (`packages/runner/src/recorder.ts`, moved there from `apps/web/src/worker` in M8): the command log of the current branch, the head, and snapshots: at tick 0, then once a sim-minute has passed and either 2 s of stepping work or 10 sim-minutes have gone by. Snapshots are gzipped JSON (`CompressionStream`; about 8× smaller) under a 48 MB budget: past it, every other older snapshot goes, keeping tick 0 and the newest four. Each snapshot's hash is a checkpoint; a command that lands on a checkpoint's tick afterwards updates its hash, except an imported checkpoint the run hasn't matched, which keeps the file's hash.
- **Seek and branch:** `seek {tick}` restores the nearest snapshot at or before the tick and steps on within the loop's budget; frames carry `head`, `replaying` and `seekTarget`, and the next diff is `full`. Behind the head, play, pause and speed are the runner's own; any other sim command branches the run there once the sim accepts it, dropping the recorded future with a notice (a refused command leaves the recording alone). At the head the runner hands control back to the sim clock. The page shows a scrubber under the control bar with a Live button.
- **Run identity:** the page wraps every command in `{run, command}`; `load` and `loadReplay` start a new run, and the worker drops commands for any other. A refused load keeps the old run under the new number, so the page's next commands still reach it.
- **Replay files** (`packages/protocol/src/replay.ts`): `{format: 'manufact-replay', version: 1, engine, scenario (as loaded), commands, endTick, checkpoints: {tick, hash}[]}`. `parseReplay` checks every field, requires a checkpoint at `endTick` (so a run played to its end always checks its end), and refuses another engine's file. The settings panel exports (`export {what: 'replay'}`) and imports (`loadReplay`) them; the worker compares hashes at each checkpoint it reaches and posts "Replay verified" or where it diverged; a recorded command the sim refuses stops the replay there and the run goes live (a seek running through it ends there). `pnpm headless --replay file.json` does the same and exits with 1 on a mismatch; its summary's `verified.complete` is true only when every checkpoint was checked, so a run cut short with `--ticks`/`--hours` (exit 0, with a stderr note) isn't mistaken for full verification.

### Desktop (stretch)

Tauri wraps the static build. Optional later work: run sim-core in a Node/Bun sidecar for larger fleets, using the same protocol. As built, the sidecar and the desktop app share one engine host; see below.

**As built in M8:**

- **The runner is a package** (`packages/runner`): `Runner`, the recorder, the views and the CSV writers moved out of `apps/web/src/worker`. They are plain TypeScript behind `RunnerHost {post, now, codec}`, so the page's Web Worker and the sidecar host the same code. `apps/web/src/worker/sim.worker.ts` is now a thin shell around it.
- **Wire format** (`packages/protocol/src/wire.ts`): messages cross a socket as one binary frame: `MFW1`, a little-endian u32 length, the JSON, then the bytes of every typed array, each 8-byte aligned. In the JSON a typed array is a slot `{"$typed": "f32", "o": offset, "n": length}` and a non-finite number is `{"$num": "NaN"}`. `decodeWire` rebuilds real typed arrays, so the bridge and the message guards see exactly what a worker would post. Truncated frames and bad slots throw.
- **The sidecar** (`tools/sidecar`, `pnpm sidecar`): a WebSocket server (`ws`) that runs one `Runner` per connection on the worker's 8 ms loop. It prints `{"listening": "ws://127.0.0.1:N"}` (`--port 0` picks a free port) and, with `--exit-with-stdin`, exits when its parent's pipe closes. Safety:
  - it binds to 127.0.0.1 only;
  - it accepts a page only from a loopback http(s) origin, `tauri://localhost` or `http(s)://tauri.localhost`, plus `--allow-origin` values; a request with no `Origin` is a local program and is allowed;
  - messages over 256 MB are refused, and a message's typed arrays together can't take more bytes than it carries (slots can't share bytes to multiply them);
  - it serves at most 8 pages at once (`--max-connections`), and a broken frame closes only its own connection;
  - while more than 4 MB is waiting to go out, frames and overlays are skipped (a newer one follows); nothing else is dropped;
  - a runner error is logged and reported to the page, never thrown out of a timer;
  - each connection starts with a handshake (`packages/protocol/src/handshake.ts`): the sidecar sends `hello {engineVersion, protocolVersion}`, and the page answers with its own only if both match, then sends its commands. A page or sidecar from another build, or from before the handshake (it sends something else first, or nothing within 5 s), is refused with a fatal error before any run starts, so the page can fall back to its own worker. `PROTOCOL_VERSION` goes up whenever a message between the page and the sim changes shape.
- **The page's end** (`apps/web/src/state/socket.ts`): `SocketWorker` implements the bridge's `WorkerLike` over a WebSocket, queueing posts until it opens and reporting a refused or dropped connection as a worker error. The bridge saves an exported file only in answer to a request, so the other end of the socket can't start a download. A tab remembers the sidecar it used (`sessionStorage`), so after switching to the worker it can switch back. `?sim=ws://127.0.0.1:8787` selects it; only a plain `ws://` address on 127.0.0.1, localhost or [::1] is accepted, so a link can't point the page at another machine. The top bar shows a "sidecar" tag, and the e2e suite runs its smoke steps against both engines.
- **The desktop app** (`apps/desktop`, Tauri 2): the web build in a native window, with the sidecar compiled by `bun build --compile` and bundled as an `externalBin`. On start, `main.rs` spawns it with `--port 0 --exit-with-stdin`, waits up to 15 s for its `listening` line, and tells the page through an initialization script (`window.__MANUFACT__ = {sidecar}`). If it doesn't start, the app opens with the Web Worker only. Settings → Engine switches between the two by reloading with `sim` set or cleared, after an in-page confirmation (the run restarts; its recording is kept only if exported); the default is the worker. When a sidecar run stops on an error, the page offers "Use this window's worker instead", the same scenario without `sim`. The page gets no Tauri permissions (an empty capability), and the CSP allows nothing remote: `connect-src 'self' ipc: http://ipc.localhost ws://127.0.0.1:*`.
- **Smoke mode:** with `MANUFACT_SMOKE=worker|sidecar`, the app points the page at that engine and registers one IPC command, `smoke_report`. The page reports once the clock passes 30 sim-seconds with robots on the floor and no error, and the app exits 0 or 1 (1 after 60 s with no report). It passes on Linux under `xvfb-run` for both engines, including with no network but loopback.
- **Desktop CI** (`.github/workflows/desktop.yml`): Linux, macOS (arm64) and Windows build the app on pull requests that touch it or what it's built from, on `v*` tags and on demand. Linux runs both smoke modes. The unsigned installers (`.deb`, `.rpm`, `.AppImage`, `.dmg`, `.msi`, `.exe`) are kept 14 days as workflow artifacts. No caches are used, since what this workflow builds is handed out. `pnpm verify` needs neither Rust nor Bun.
- **Speed, measured:** on the large floor (200 robots, 1000 orders/h, speed 100, 4 cores) the Web Worker in headless Chromium ran at about 22× real time and the sidecar at about 15.5×; the Node headless runner, with no page at all, at about 30×. The sim's planner dominates the sidecar's profile; encoding is negligible. The sidecar moves the sim out of the browser's process (no background-tab throttling, its own memory); it isn't a faster engine.

### Extensibility for the pallet center

Facility type is a `FacilityModule` interface. It provides the layout generator, entity types, systems to register, and render components. The tote G2P module is the first implementation. The pallet/shipping module (inbound docks, depalletize, conveyors, palletize, forklifts/AGVs) is the second; both are described below.

**As built in M9: facility modules** (#54). The tote run is unchanged: `test/golden.test.ts` pins the state hash and metrics of every built-in scenario, and the refactor kept every one.

- **sim-core** (`src/facility.ts`, `src/facilities/`): a `FacilityModule` gives a facility's `kind` and `name`, its entity tables (`entityKinds`, created in that order), the settings it reads (`settingKeys`), `seedProblem` and `seed`, its systems in tick order, `createMetrics` and `recordMetrics`, and `onSettings` for changes it reflects in its entities. The engine (clock, random streams, store, command intake, hashing, planner, motion) is shared. `FACILITIES[kind]` holds the modules and `facilityOf(state)` finds a run's. `createSim({facility})` picks one; tote G2P (`toteG2P`) is the default. A state names its facility only when it isn't tote, so tote states, their hashes and `ENGINE_VERSION` (0.6.0) stayed as they were, and older replay files still verified. 0.7.0 later fixed each outbound trailer's capacity when it docks, which changed pallet states, so it refuses 0.6.0 replays and snapshots of both facilities. 0.8.0 does the same for the trailers already docked when a pallet floor is seeded, so it refuses 0.7.0 files. `restoreSim` refuses a facility it doesn't know.
- **protocol:** a scenario has an optional top-level `facility` (absent means tote, so version-1 files stay valid); `scenarioFacility` reads it and `simOptions` passes it on. `ready.world` and each diff say which facility they describe (`facility: 'toteG2P'`): a diff is the shared part (`DiffCommon`: tick, samples, metrics, faults, technicians) plus the facility's rows (for tote, `ToteDiff`: orders and their counts, stations, dropped pods). The page refuses a `ready` whose facility isn't the scenario's.
- **runner** (`src/facility.ts`): `facilityViews(kind)` gives the runner what depends on the facility: the static world, robot frames, entity views, a differ that keeps its own tallies between diffs, and the CSV exports. Recording, seek, replay, faults, technicians and overlays stay shared.
- **headless:** `--facility` (default `toteG2P`) chooses the facility; a scenario or replay file carries its own.
- **web** (`apps/web/src/facilities/`): `FACILITY_UI[kind]` gives a facility's label and the scene layers only it has (tote: fixtures and pods). The floor, robots, paths, highlights, fault markers and technicians are shared. The URL takes `facility=` (absent means tote, so older links work), and the scenario picker groups the built-in scenarios by facility.
- **Adding a facility:** add its kind to `FACILITY_KINDS`, a module to `FACILITIES`, its views to `facilityViews`, its diff to `DiffMessage`, and its entry to `FACILITY_UI` and `FACILITY_LABELS`; give it presets in `SCENARIO_PRESETS` with `facility` set. The type checker points at each place a facility must be handled.
- **Not yet split:** settings stay one flat `SimSettings` (each module lists the keys it reads), fault targets and handlers are still the tote catalog, and the tote views stay in `packages/runner/src/views.ts`. The pallet center (#55) is where those seams get their second user.

**As built in M9: the pallet shipping center** (#55). A second facility, `palletShip`, runs on the same engine. The tote golden hashes are unchanged.

- **The flow** (`packages/sim-core/src/facilities/pallet.ts`), a cross-dock with a case buffer:
  1. Inbound trucks arrive at random (`inboundTrucksPerHour`), wait in a yard of at most three, and back onto a free inbound door. Their single-SKU pallets are chosen to keep the buffer stocked: up to half its capacity, shared out by SKU popularity, plus what waiting orders need.
  2. Forklifts carry each pallet to a depalletizer, which puts its cases on the conveyor to the case buffer one at a time while the conveyor and buffer have room.
  3. Store orders (cases per SKU) come from the shared order generator. Once the buffer holds an order's cases, the WMS books them and releases it to a free palletizer, where an empty pallet starts. The buffer sends the booked cases down the conveyor.
  4. The palletizer stacks a case every `palletizeCaseMs`; a complete order is `staged`, and a forklift takes its pallet to the outbound trailer with the most room.
  5. Outbound trailers come on a schedule and leave when full or due; the orders aboard ship then, late if past their cutoff. Each trailer's size is fixed from `trailerPallets` when it docks, so changing the setting affects only trailers that dock afterwards.

  Order statuses add `building`, `staged` and `loaded` to the shared lifecycle.
- **Reuse:** forklifts are robots and pallets are pods, so the planner, reservations, motion, charging, allocation, deadlock recovery, technicians and robot faults are the tote ones. A pallet move is a `movePallet` task: fetch the pallet, carry it to a dock or station, set it down. `stationDown` also takes depalletizers and palletizers. Two faults are new: `conveyorJam` (nothing moves on or off the conveyor until a technician clears it) and `damagedCase` (the next case a palletizer scans is written off, and its line books another).
- **Floor** (`packages/layouts/src/pallet.ts`, `generatePalletShip`, presets `small` and `medium`): dock doors along the south wall (inbound west, outbound east), depalletizers and palletizers along the north wall in the same U-shaped pockets as pick stations, a highway ring, parking and chargers, and the case buffer in the middle. The conveyor is overhead: it is drawn, but it isn't a floor zone. `layout.pallet` holds the pallet-only parts.
- **Absent, not empty:** pallet tables (trailers, cases, the buffer), settings (`PALLET_SETTING_KEYS`, with `PALLET_DEFAULTS` for the tote settings a pallet floor changes) and metrics (`metrics.pallet`) exist only on a pallet run. So a tote state, its hash and `ENGINE_VERSION` stay as they were.
- **protocol:** the floor and settings are checked per facility (`FACILITY_SCHEMAS`). The presets `pallet-small`, `pallet-busy` and `pallet-faults` sit in `SCENARIO_PRESETS` with `facility: 'palletShip'`. A diff is `ToteDiff | PalletDiff`; the pallet rows are orders and their counts, stations, trailers, the pallets standing on the floor, the buffer and dropped pallets. A trailer is inspectable.
- **runner** (`src/pallet.ts`): the pallet world, station, trailer, pallet and buffer views, and the inspector's stations, pallets and trailers. Forklifts, orders, chargers and faults use the shared views.
- **headless:** `--facility palletShip --preset small` (presets are checked against the facility). The small floor for 4 sim-hours with seed 42 gives the same hash twice and moves 178 pallets with no forklift running flat.
- **web** (`apps/web/src/facilities/pallet/`): dock doors with a trailer backed onto each, the overhead conveyor and the case buffer (filled to its level, red while jammed; clicking it selects the conveyor), and pallets standing or on a forklift's forks, as one instanced mesh. The settings panel shows the facility's fields, including a "Docks and pallets" group. The orders chips, the dashboard tiles ("Trailers in", "Pallets in", "Cases") and the inspector follow the running facility.
- **Tests:** `test/golden.test.ts` pins the three pallet presets as well as every tote one. Its sim-core, layout, protocol, runner and headless tests sit next to the code. The e2e smoke test opens a pallet scenario, clicks a forklift, injects a stall and checks the status chips.

**Congestion demo** (a third facility, `congestion`). A floor packed with robots, for watching the planner in extreme congestion and measuring it. The tote and pallet golden hashes are unchanged.

- **The demo** (`packages/sim-core/src/facilities/congestion.ts`, floor in `packages/layouts/src/congestion.ts`): an open square of storage cells with no pods, a charger row along the north and south edges and one charger at each end of the middle row. Every open cell but `freeCells` (a floor option) holds a robot. The primary robot (the lowest ID) shuttles west and east along the middle row; every other robot shuttles north and south, each time to a random charger on the far side. On arrival a robot pauses `dwellMs`, then sets off again. A trip is a `shuttle` task with phase `toCharger`, so `goalsFor` gives its goal unchanged. Batteries don't drain (`CONGESTION_DEFAULTS`).
- **Planner and recovery unchanged:** systems are `shuttle`, `planPaths`, `resolveDeadlocks`, `move`. Deadlock recovery detects stuck robots and cycles but can't free them: moving a blocker (only one with no task or a park task) and breaking a cycle (which may release the breaker's task) both send a robot to a free parking spot, and this floor has none. No faults system runs, so `injectFault` and `resolveFault` are refused (`FacilityModule.faults: false`) and the inspector shows no fault controls. Expect gridlock: on the packed preset almost every plan fails, mostly because robots resting in the way wall the goal off, or someone rests on the goal itself.
- **Planning metrics:** `PlanContext.stats` (optional) makes `CooperativeAStar` count calls, plans found, searches, failures by reason (no start interval, goal held, walled off by the prune, expansion limit, exhausted) and nodes expanded; counting never changes a plan. `planPaths` passes `metrics.planning.planner` when the run keeps planning metrics, which only congestion floors do (`metrics.planning`, absent elsewhere, so other hashes stay). The facility adds waiting robot-ticks, stuck robots, deadlocks, yields, and trip times against each trip's free-flow time (the same planner on an empty table). `metricsSummary(state).planning` gives the derived figures (success rate, nodes per call, waiting share, failure shares, congestion factor, the primary robot's trips); each minute's sample carries the cumulative plan calls, plans found, nodes expanded, waiting and robot ticks, trips, trip and free-flow ticks and the primary robot's trips. Searches, failure reasons, stuck robots, deadlocks and yields are run totals only, in `metrics.planning` and `metricsSummary`.
- **Wall-clock time** is not in the state (sim-core may not read a clock): `timedPlanner(planner, now)` in `packages/runner` wraps a planner and times each call. The headless runner uses it on congestion floors and reports `planningWall` (planner ms, ms per call, and the run's total stepping time for comparison).
- **protocol, runner, web:** presets `congestion-packed` (14 × 14, 143 robots) and `congestion-small` (9 × 9, 48 robots); `CongestionWorld` names the primary robot. Its diffs carry empty order, station and pod rows so every diff has them. The metrics CSV is the planning series (`planningCsv`). The page draws a beacon over the primary robot and rings on its two chargers, shows planning tiles and charts in the dashboard and planning figures in the header, and hides the orders panel. `?facility=congestion&preset=packed` opens it; `pnpm headless --facility congestion --preset packed --hours 0.25` runs it.

### Quality and tooling

- Vitest for unit, determinism (state hash), and property tests on the planner (no collisions or deadlocks over random seeds)
- Headless benchmark in CI
- Playwright smoke test (app loads, sim runs, selecting a robot opens the inspector)
- Biome (lint + format) and `tsc -b`
- GitHub Actions CI, with the web build deployed to GitHub Pages

### Agent readiness (per `thepolytheist/agent-ready`)

agent-ready grades the repo deterministically across six categories:

- agent instructions
- tests
- type and lint checks
- CI
- setup clarity
- guardrails

Target: **grade A or better**, enforced in CI by running the agent-ready release tarball with `--min-grade A`. M0 delivers:

- `AGENTS.md` (canonical, >300 chars, under 40 KB) with exact install, dev, test, typecheck, and lint commands, the repo map, determinism rules for sim-core, and branch/PR conventions. A short `CLAUDE.md` points to it.
- One-command checks:
  - `pnpm test` (Vitest, with tests from day one)
  - `pnpm typecheck` (`tsc -b`)
  - `pnpm lint` (Biome for lint and format)
- CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, test, build, and the agent-ready gate.
- Setup clarity:
  - README has a setup section
  - `pnpm-lock.yaml` is committed
  - Node is pinned via `.nvmrc` and `packageManager` in `package.json`
  - `.env.example` documents the (currently empty) variable set
- Guardrails:
  - `CONTRIBUTING.md`
  - `.githooks/pre-commit` (lint + typecheck on staged files, enabled with `git config core.hooksPath .githooks` via a `prepare` script)
  - a `.gitignore` covering `node_modules`, `dist`, `.env`, and `src-tauri/target`
- PR and issue templates plus `dependabot.yml`, mirroring agent-ready's `.github/` layout.

### ELI5 guides (per `thepolytheist/eli5`)

- The eli5 skill writes generated `ELI5.md` files (with an `<!-- eli5:generated commit=… -->` marker) next to the most complex folders. Expected targets are root, `packages/sim-core`, its `systems/`, the planner, `packages/protocol` (a Bridges section for the worker boundary), and `apps/web` scene/inspector.
- The **upkeep block** goes into `AGENTS.md` between `<!-- eli5:begin -->`/`<!-- eli5:end -->` and tells future agents to run `/eli5 refresh` after changing described code.
- Cadence:
  - First full eli5 run when M1 code lands.
  - After that, every milestone's last issue is "Refresh ELI5 guides", which runs `/eli5 refresh` on committed code.
  - CI optionally runs eli5's `scripts/check.sh --eli5-only .`, which validates markers, links, and the upkeep block, by fetching that script from the eli5 repo.
