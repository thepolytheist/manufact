<!-- eli5:generated commit=5972a7b -->
# apps/web

The browser app: it runs the simulation in a Web Worker and draws the warehouse in 3D, with
controls for the clock, panels to inspect anything you click, an orders table, a faults panel
and overlays.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Runs [sim-core](../../packages/sim-core/ELI5.md) inside a Web Worker, so a busy floor
  never freezes the page. It builds the world from a [layouts](../../packages/layouts/ELI5.md)
  preset.
- Talks to that worker only through the message types in `packages/protocol` (see Bridges).
- Built by `pnpm build` (Vite) and deployed to GitHub Pages from `main`; `pnpm e2e` loads the
  built app in Chromium (`e2e/smoke.spec.ts`).

## What's inside

- `worker/`: the simulation side. `runner.ts` is the loop without the worker: it owns the
  `Sim`, paces it against wall time, applies commands, and posts messages on their own
  cadences. `views.ts` turns sim state into the plain views the page shows (orders, stations,
  faults, technicians, dropped pods, one entity with its faults, inject menu and timeline, path
  and heat overlays). `sim.worker.ts` is the thin shell
  that wires the runner to `postMessage` and a timer.
- `state/`: the page side of the channel. `bridge.ts` starts the worker, sends commands and
  keeps the two newest pose frames. `store.ts` is a Zustand store (orders, counts per status,
  stations, faults, technicians, dropped pods, metrics, the selection and its inspector view, overlays); `reduce` turns each
  worker message into store changes.
- `scene/`: the 3D view (React Three Fiber). Floor tiles, pods, robots and highlight rings are
  instanced meshes, one draw call each, so hundreds of robots stay cheap. `layout3d.ts` holds
  the pure maths: cell to world position, colours, blending two frames, writing instance
  matrices. `CameraRig.tsx` does orbit, top-down and follow-a-robot. `pick.ts` turns clicks
  on instances into a selection, ignoring drags. `FaultMarkers.tsx` puts a red ring and post on
  everything with an open fault, `Technicians.tsx` walks the repair crew between jobs, and
  dropped pods are drawn askew where they fell.
- `ui/`: the HTML panels. `ControlBar` (play, step, speed, clock, figures, camera, overlays,
  floor picker), `Inspector` (live fields and timeline of the selected entity), `OrdersPanel`
  (a hand-rolled virtualized table with status chips), `OrderDetail`, `FaultsPanel` (open and
  recently resolved faults with the MTTR; a row selects its fault) and `FaultControls` (the
  inspector's list of an entity's faults with "Resolve now", and the inject menu, which lists
  every fault the entity can take and greys out the ones it can't take now). `faults.ts` holds
  their plain helpers. `scenario.ts` reads
  and writes the run settings in the URL.

## Bridges

**Page ↔ worker (`packages/protocol`):** the page sends `Command`s: sim commands (pause,
resume, speed, settings, inject and resolve faults), which the sim records so replays repeat them, and runner commands
(`load`, `step`, `select`, `overlays`), which only steer the loop. The worker answers:

- `ready` after each load: the layout, the scenario and the fixed entities.
- `frame` about 30 times a second: the clock plus one `Float32Array` with `ROBOT_STRIDE`
  numbers per robot (id, x, z, heading, lift, state code, battery, carried pod). It is sent as
  a transferable buffer, and the scene reads it straight into instance matrices.
- `diff` about 4 times a second: orders changed since the last one (found from new events),
  every open fault and those just resolved, station views (a pack station or the problem-solve
  desk counts the totes it holds), technicians, dropped pods and the metrics summary.
- `inspect` about 4 times a second while something is selected, and `overlay` about twice a
  second while an overlay is on. The worker computes these only when they are wanted.
- `error` when the sim throws: the loop stops until the next load, and the page shows it.
  A load that fails to build leaves the current run going and is reported as a plain error.

Both sides run `isCommand` / `isWorkerMessage` on what arrives. Robot positions in a frame are
computed by sim-core's `robotPose` at a fractional tick, so motion between whole ticks is
smooth.

## Gotchas

- Pose frames never go through React. The bridge keeps them in a plain object and the scene
  reads it every animation frame, drawing one frame interval behind so it can blend
  between the two newest frames. Putting frames in the store would re-render 30 times a
  second.
- When the floor is too busy for the asked speed, the runner drops the backlog rather than
  falling further behind; the control bar then shows the speed actually reached.
- A command the sim refuses (say, a settings value out of range) is reported with an `error`
  message and dropped; the run keeps going.
- The URL is the scenario: `?preset=large&robots=200&seed=7&ordersPerHour=1000&speed=2`.
  Bad values fall back to defaults with a notice. `e2e=1` adds `window.__manufact` hooks for
  the Playwright test and nothing else.
- Scene objects carry `userData.ref` (or an instance id that maps to one) so a click knows
  what it hit. A robot parked under a pod is hidden by it, so clicking there selects the pod.
