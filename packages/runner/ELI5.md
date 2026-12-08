<!-- eli5:generated commit=5b54226 -->
# packages/runner

The simulation side of the web app: it runs the engine (in the page's Web Worker or in the
sidecar process), keeps a recording of the run so you can go back in time, and sends the page
what it needs to draw.

## Where it fits

- Hosted by [apps/web](../../apps/web/ELI5.md)'s `src/worker/sim.worker.ts`, and by
  `tools/sidecar`, which runs one runner per page connected to it over a local WebSocket.
  The desktop app bundles that sidecar. A host gives it `post`, `now` and a gzip codec.
- Runs [sim-core](../sim-core/ELI5.md): `createSim` for a new run,
  `restoreSim` to go back to a snapshot, the command log to replay.
- Speaks only the messages in `packages/protocol`, through the page's `state/bridge.ts`.
- It is plain TypeScript with no worker APIs, so Vitest drives
  it in Node with a fake clock and a fake `post`, and Node or Bun can host it.

## What's inside

- `runner.ts`: the loop. Each `loop()` turns the wall time since the last one, times the
  speed, into ticks owed, runs them within a 25 ms budget, and posts frames, diffs, inspector
  views and overlays when each is due. It applies commands from the page, keeps the run's
  current scenario (the loaded one plus each applied settings or speed change), and holds the
  replay logic described below.
- `recorder.ts`: the recording of the current branch of the run: every command record
  (including a recorded future still to replay), the head (the furthest tick reached),
  snapshots of the state and their checkpoint hashes.
- `facility.ts`: `facilityViews(kind)`, what the runner sends that depends on the kind of
  warehouse: the static world, robot frames, entity views, the facility's rows in each diff
  (with its own running order counts) and the CSV exports. Tote goods-to-person's are built
  from `views.ts` and `csv.ts`; pallet shipping's from `pallet.ts`; the congestion demo's from
  `congestion.ts`.
- `pallet.ts`: what a pallet floor adds: its fixtures, trailers, the pallets standing on the
  floor, the case buffer, and inspector views of its stations, pallets and trailers. Forklifts,
  orders, chargers and faults use the shared views, since they are the same entities.
- `congestion.ts`: the congestion demo's static world (which robot is the primary), its
  metrics CSV (`planningCsv`, one row of planning figures per minute) and `timedPlanner`, which
  wraps a planner and times each call on the host's clock. That time stays outside the sim's
  state; the headless runner reports it. Congestion diffs carry empty order and station rows.
- `views.ts`: plain views of the sim for the page: orders, stations, faults, technicians,
  dropped pods, one entity in detail, overlays and counts.
- `csv.ts`: the metrics and orders CSV files.
- `format.ts`: `formatClock`, shared with the page's panels.
- The hosts, elsewhere: `apps/web/src/worker/sim.worker.ts` wires the runner to `postMessage`,
  a timer and gzip; `tools/sidecar/src/server.ts` wires it to a socket, encoding each message
  in the wire format and skipping frames and overlays while the socket is backed up.

**Recording.** After each tick boundary the recorder copies new command records and moves the
head. It snapshots at tick 0, then once a sim-minute has passed and either 2 s of stepping
work or 10 sim-minutes have gone by, so a seek re-runs only a few seconds of work on any
floor. A snapshot is the state as JSON without its floor, gzipped (about 8× smaller). Past a
48 MB budget it drops every other older snapshot, always keeping tick 0 and the newest four.
Checkpoint hashes are tiny and all kept. The sim keeps the newest 50,000 events and 20,000
shipped orders, so a long run's memory stays bounded.

**Seeking.** `seek` restores the nearest snapshot at or before the target, with the rest of the
log as its replay, then steps to the target a budget's worth per loop. While it runs, frames
carry `seekTarget`, and sim commands are refused with "Wait for the seek to finish."; a newer
seek replaces it. The first diff after it is full.

**Replaying and branching.** Behind the head the runner is replaying. Play, pause and speed are
its own (`transport`), so they leave the recording alone. Any other sim command is applied,
and once the sim accepts it the run branches (a refused one changes nothing): `endReplay()`
drops the recorded future, the recorder forgets everything after now, and a
notice says so. At the head the runner goes live, setting the sim clock to match the transport.

**Replay files.** `export {what: 'replay'}` writes the scenario as loaded, the log, the head and
the checkpoints (plus the head's hash when the sim is there). `loadReplay` plays one from tick
0 as a replaying run and compares the hash at each checkpoint it reaches: the first mismatch
posts "Replay diverged at …", and matching them all posts "Replay verified". A recorded
command the sim refuses stops the replay there ("Replay stopped at …") and the run goes live;
a seek running through it ends there too.
From a branch or a stop the recording is the run's own, its checkpoint at that tick included.

## Bridges

**Page → worker:** `Envelope {run, command}`. A `load` or `loadReplay` starts a new run number;
a command for any other run is dropped silently, since its run is gone. Malformed messages
and bad scenarios or replays are reported with an `error` naming the problems. A refused load
keeps the old run but takes the new number, since the page has moved on to it.

**Worker → page:** `ready` after a load, then `frame`, `diff`, `inspect`, `overlay`, and on
request `export`; `scenario` when the running scenario changes; `notice` and `error`. The
[apps/web guide](../../apps/web/ELI5.md) lists what each carries.

## Gotchas

- A checkpoint is the hash once every command of its tick is applied. A command that lands on
  a tick after its snapshot was taken (sent while paused) updates that checkpoint's hash, or
  a replay could never match it. An imported checkpoint this run hasn't matched keeps the
  file's hash, so a re-export carries a mismatch on instead of hiding it.
- Snapshots fall where wall time says (heavy floors snapshot more often), but where a seek
  lands never depends on that: the state at a tick is the same whichever snapshot it came from.
- Seeking to an old time is slower once the budget has thinned the snapshots there.
- While replaying, the sim's own recorded pauses are passed over; only the transport pauses.
- A replay from another engine version is refused before it runs.
