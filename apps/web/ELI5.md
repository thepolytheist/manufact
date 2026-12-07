<!-- eli5:generated commit=668db5c -->
# apps/web

The browser app: it runs the simulation in a Web Worker and draws the warehouse in 3D, with
controls for the clock, panels to inspect anything you click, an orders table, a faults panel,
overlays, a settings panel with scenario files, a metrics dashboard with CSV export, and a
replay scrubber with replay files.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Runs [sim-core](../../packages/sim-core/ELI5.md) inside a Web Worker, so a busy floor
  never freezes the page, or, with `?sim=ws://127.0.0.1:8787`, in the sidecar process. It builds the run from a scenario (`packages/protocol`): a seed,
  a [layouts](../../packages/layouts/ELI5.md) floor and settings.
- Talks to that worker only through the message types in `packages/protocol` (see Bridges).
- Built by `pnpm build` (Vite) and deployed to GitHub Pages from `main`; `pnpm e2e` loads the
  built app in Chromium (`e2e/smoke.spec.ts`).

## What's inside

- `worker/sim.worker.ts`: the thin Web Worker shell around
  [`@manufact/runner`](../../packages/runner/ELI5.md), which owns the `Sim`, paces and records
  it, and builds the views, overlays and CSV files the page shows.
- `state/`: the page side of the channel. `bridge.ts` starts the worker (or, given a sidecar
  address, a `SocketWorker` from `socket.ts`, which looks the same to it), sends commands and
  keeps the two newest pose frames; it stamps each command with the run it is for, and saves
  CSV and replay exports as downloads. `store.ts` is a Zustand
  store (orders, counts per status, stations, faults, technicians, dropped pods, metrics and
  their per-minute samples, the current scenario, the selection and its inspector view,
  overlays, which panels are open); `reduce` turns each worker message into store changes.
  It keeps at most 5,000 orders, dropping the oldest shipped ones.
- `facilities/`: each kind of warehouse's label and own scene layers (tote: stations and pods). The scenario
  picker groups built-in scenarios by facility, and the URL takes `facility=` (tote when left out).
- `scene/`: the 3D view (React Three Fiber). Floor tiles, pods, robots and highlight rings are
  instanced meshes, one draw call each, so hundreds of robots stay cheap. `layout3d.ts` holds
  the pure maths: cell to world position, colours, blending two frames, writing instance
  matrices. `CameraRig.tsx` does orbit, top-down and follow-a-robot. `pick.ts` turns clicks
  on instances into a selection, ignoring drags. `FaultMarkers.tsx` puts a red ring and post on
  everything with an open fault, `Technicians.tsx` walks the repair crew between jobs, and
  dropped pods are drawn askew where they fell.
- `ui/`: the HTML panels. `ControlBar` (play, step, speed, clock, figures, camera, overlays,
  scenario picker, Metrics and Settings buttons), `Inspector` (live fields and timeline of the selected entity), `OrdersPanel`
  (a hand-rolled virtualized table with status chips), `OrderDetail`, `FaultsPanel` (open and
  recently resolved faults with the MTTR; a row selects its fault) and `FaultControls` (the
  inspector's list of an entity's faults with "Resolve now", and the inject menu, which lists
  every fault the entity can take and greys out the ones it can't take now). `faults.ts` holds
  their plain helpers. `SettingsPanel` edits a draft of the scenario, grouped (run, floor,
  fleet, battery, orders, inventory, stations, packing, faults), checks each field as you
  type, and either applies runtime settings now or restarts with the new scenario; it also
  exports and imports scenario files, and, when a sidecar is available (the desktop app
  offers its own), chooses the engine by reloading with `sim` set or cleared, once you confirm (the run restarts).
  When a sidecar run stops on an error, the page offers the worker instead, with the same scenario. `settingsFields.ts` describes every field (label, unit,
  display scale, whether it needs a restart) and works out what a draft changes. `files.ts`
  names, writes and reads the files. `Dashboard` shows headline tiles and five `LineChart`s
  (hand-rolled SVG with a hover readout) over the last hour, four hours or the whole run;
  `charts.ts` holds their pure maths (scales, ticks, paths, downsampling, rates per hour).
  `scenario.ts` reads and writes the scenario in the URL. `Timeline` is the replay scrubber
  under the control bar (`scrub.ts` moves it by keyboard), with a Replay tag and a Live button
  while behind the head; the settings panel also exports and imports replay files.

## Bridges

**Page ↔ worker (`packages/protocol`):** the page sends `Command`s: sim commands (pause,
resume, speed, settings, inject and resolve faults), which the sim records so replays repeat them, and runner commands
(`load`, `loadReplay`, `step`, `seek`, `select`, `overlays`, `export`), which only steer the
loop. Each goes in an `Envelope` with its run number; the worker drops one for an older run.
The worker answers:

- `ready` after each load: the layout, the scenario and the fixed entities.
- `scenario` when an applied settings or speed change alters the run's current scenario, so
  the settings panel, the URL and an export match what is running.
- `frame` about 30 times a second: the clock (with the recording's head, whether it is
  replaying, and any seek under way) plus one `Float32Array` with `ROBOT_STRIDE`
  numbers per robot (id, x, z, heading, lift, state code, battery, carried pod). It is sent as
  a transferable buffer, and the scene reads it straight into instance matrices.
- `diff` about 4 times a second: orders changed since the last one (found from new events),
  every open fault and those just resolved, station views (a pack station or the problem-solve
  desk counts the totes it holds), technicians, dropped pods, the metrics summary, order
  counts per status and the per-minute metric samples added since the last diff. After a seek
  one diff is `full`: the store replaces its orders, faults and samples instead of merging.
- `export` in answer to an `export` command: the metrics or orders CSV, or the replay JSON.
- `notice` for things to tell the user that aren't errors: a branch, a replay verified or
  diverged, an orders file missing forgotten orders.
- `inspect` about 4 times a second while something is selected, and `overlay` about twice a
  second while an overlay is on. The worker computes these only when they are wanted.
- `error` when the sim throws: the loop stops until the next load, and the page shows it.
  A load that fails to build leaves the current run going and is reported as a plain error.

Both sides run `isCommand` / `isWorkerMessage` on what arrives. Robot positions in a frame are
computed by sim-core's `robotPose` at a fractional tick, so motion between ticks is smooth.

With a sidecar the same messages travel over a WebSocket in the wire format (`encodeWire`),
which rebuilds the typed arrays on arrival, after a `hello` handshake that refuses a sidecar from
another build. A sidecar that can't be reached, goes away or is refused shows as a crashed worker.

## Gotchas

- Pose frames never go through React. The bridge keeps them in a plain object and the scene
  reads it every animation frame, drawing one frame interval behind so it can blend
  between the two newest frames. Putting frames in the store would re-render 30 times a
  second.
- When the floor is too busy for the asked speed, the runner drops the backlog rather than
  falling further behind; the control bar then shows the speed actually reached.
- A command the sim refuses (say, a settings value out of range) is reported with an `error`
  message and dropped; the run keeps going.
- The URL is the scenario: `?preset=large&robots=200&seed=7&ordersPerHour=1000&speed=2`,
  plus any floor field or setting by its name. Only values that differ from the preset are
  written. Bad values fall back to defaults with a notice.
- An exported scenario holds the settings as they are now, so a run whose settings changed
  midway exports as one that starts with the new values. A replay file keeps the timing.
- Both CSVs come from the worker's sim state, not the store, so the orders file goes past the
  store's 5,000-order cap, up to the newest 20,000 shipped orders the sim keeps (a notice says
  how many earlier ones are gone). The metrics file keeps the last 7 days of samples.
- Scrubbed back, play, pause and speed only replay the recording. Any other change branches
  the run there and throws the recorded future away, with a notice.
- Carriers leave every 30 minutes by default, so shipping and the hourly rate come in steps;
  the cycle-time chart skips 10-minute buckets that shipped nothing. `e2e=1` adds `window.__manufact` hooks for
  the Playwright test and nothing else.
- Scene objects carry `userData.ref` (or an instance id that maps to one) so a click knows
  what it hit. A robot parked under a pod is hidden by it, so clicking there selects the pod.
