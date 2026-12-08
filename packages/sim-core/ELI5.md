<!-- eli5:generated commit=5b54226 -->
# sim-core

The simulation engine: it holds everything that exists in the warehouse and moves it forward
in fixed time steps, the same way every time for the same inputs.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Relies on [layouts](../layouts/ELI5.md) for the floor plan it builds the starting world
  from.
- Robots find their way with [nav](src/nav/ELI5.md): the move graph, the reservation
  timetable and the path planner.
- Orders flow through [order flow](src/orders/ELI5.md): arrival, stock booking, picking,
  packing and shipping.
- Things break and get fixed in [faults](src/faults/ELI5.md): robot, pod, station and item
  faults, technicians and the problem-solve desk.
- Used by `tools/headless` (runs it in Node and prints a summary), by `packages/protocol`
  (which reuses its command and entity types), by the repo test `test/determinism.test.ts`,
  and by the [web app](../../apps/web/ELI5.md), whose Web Worker runs it and reads the state
  to build what the page shows.

A run is `createSim({ seed, layout, settings, facility })`, or `restoreSim(state, { layout })` to carry
on from a saved state. Then the only ways in are commands (`enqueue`) and time (`step` or
`advance`). The ways out are the state, its hash and the event log.

## What's inside

- `index.ts`: `createSim` and `restoreSim` tie the pieces together and define `SimState`, the
  whole run as plain JSON (seed, settings, clock, random streams, world, commands, metrics).
  A saved state leaves out the floor; `restoreSim` takes it back, and refuses another engine's or a facility it doesn't know.
- `facility.ts`, [`facilities/`](src/facilities/ELI5.md): a `FacilityModule` is one kind of warehouse: tote goods-to-person
  (the default), pallet shipping, or the congestion demo. It owns its entity tables, the settings it reads, seeding, its systems and their order,
  and its metrics; the engine is shared. A state names its facility only when it isn't tote, so tote hashes are unchanged.
- `clock.ts`: the tick counter, pause and speed. `TickPacer` turns real elapsed time into a
  whole number of ticks without losing any to rounding.
- `rng.ts`: the seeded random number generator, with named streams such as `'inventory'`.
- `model.ts`: the entity types (robots, pods, SKUs, orders, totes, stations, chargers,
  faults, technicians, tasks) and the `World`, one table per kind.
- `settings.ts`: fleet size, catalog, robot speeds, battery rates, the allocator name, the
  order profile, picker and packer times and error rates, background fault rates (all 0 by
  default), cycle-count and problem-solve times, with the ranges `updateSettings`
  checks against. Its `*Problem` functions explain a bad value or combination in words, for
  the scenario schema and the UI to reuse.
- `store.ts`: those tables: plain objects keyed by numeric ID.
- `seed.ts`: builds the starting world from a layout: pick, pack and ship stations, the
  problem-solve desk, chargers, pods, robots, technicians and stock. Every SKU gets at least one bin and popular SKUs get more, on
  different pods. It refuses, before building anything, a fleet with no parking spot each
  (chargers don't count: a robot done charging needs somewhere to go) or a catalog too big for
  the bins. `seedProblem` runs the same checks without building, for the scenario schema.
- `systems/`: what happens inside a tick, in the facility's order (tote's here): new orders, faults, the WMS, the charging
  policy, allocation, task progress, picking at stations, path planning, deadlock recovery,
  motion, charging energy, packing, the problem-solve desk and shipping, restocking and cycle
  counts, then metrics. Each turns the state at tick `now` into the state at `now + 1`.
- `nav/`, `orders/` and `faults/`: see their guides above.
- `metrics.ts`: running totals for throughput, cycle time, utilization, station idle time,
  pod reuse and units shipped, written off and lost, plus fault counts and MTTR, and `metricsSummary`, which turns them into readable figures.
  Each sim minute it appends a sample of running totals to `metrics.series` (at most a week)
  and forgets shipped orders past the newest `keepShippedOrders`; the totals still count them.
- `tasks/`: tasks (fetch a pod, charge, park, yield) and their phases, the `TaskAllocator`
  strategy (greedy nearest idle robot by default) and the parking spots: storage cells that
  are no pod's home and that an empty robot can reach and leave.
- `robots/kinematics.ts`: speed profiles, turn and lift times, and battery drain.
- `robots/pose.ts`: `robotPose` says where a robot is at a fractional tick (part-way along
  a run, part-way through a turn, a pod half raised), so the 3D view moves smoothly between
  ticks. It only reads the state.
- `commands.ts` and `intake.ts`: what a command can be, how one is checked, and how it is
  applied and recorded.
- `events.ts`: the append-only event log, with timelines and subscribers. With `retainEvents`
  it keeps only the newest (seqs stay absolute); metrics still see every event, so no hash moves.
- `hash.ts`: a hash of the state that ignores key order. `json.ts`: copy and deep-freeze
  helpers, so stored commands and events belong to the sim.

## Bridges

**Outside world → sim (commands):** callers never change `state` directly. `enqueue`
validates a command, keeps its own copy and holds it until the next tick boundary. There,
`intake.ts` applies it and appends `{ tick, seq, command }` to `state.commands` before
emitting `CommandApplied` and any events the command caused, so a subscriber always sees a log
that explains the state. Passing that list back with the run's original options, as
`createSim({ seed, tickMs, layout, settings, replay })`, re-applies each command at its recorded tick, which is how a run is reproduced;
`restoreSim` takes the rest of a log from a saved state's tick, which is how the web app seeks.
End a replay with `flush()`: it applies commands recorded at the last tick (a closing pause,
say) without another tick. `replayRemaining` says how much of the log is left, `endReplay()`
drops it (a branch), and a refused record stays unapplied, so that replay never reads as complete.

**Sim → observers (events):** systems call `events.emit`, and subscribers see each event as
it happens. The web worker reads the log with `events.since(seq)` to find which orders changed
and `timeline(ref)` for the inspector. Events are a record, not state: they
are left out of the state hash. The log stores frozen copies, so a subscriber can't change
history. A subscriber that throws can't break the sim either: the others still run, and
`step`, `advance` or `flush` throws the errors together as a `SubscriberError` once the state
is consistent. Its `result` says what the call did, so a frame is never sent twice. A subscriber
can't step the sim itself (those calls throw), but it can `enqueue`: the command waits for the next tick boundary.

## Gotchas

- Lint rules ban wall clocks, `Math.random`, timers and Node APIs in `src/`. Randomness
  must come from a named stream (`stream(state, name)`), so adding draws in one system
  doesn't change the numbers another system gets.
- Table iteration order is by ID because JavaScript lists integer object keys (up to
  2^32 − 2, where `insert` stops) in ascending order. Don't switch tables to `Map` without
  keeping that guarantee.
- `pause`, `resume` and `setSpeed` only queue commands: the change shows up at the next
  `step`, `advance` or `flush`, not immediately. Inside one `advance`, a pause or speed change
  reached at a tick boundary affects the rest of that frame.
- Speed is capped at 1000× (`MAX_SPEED`), and one `advance` call runs at most 100,000 ticks
  (`MAX_TICKS_PER_ADVANCE`). A frame past that bound loses the rest of its time instead of
  carrying it, like a game skipping the time a background tab was away.
- During a replay the log already holds every command. A subscriber that enqueues in reaction to events would add them a second time, so don't.
- Robot work comes from orders: the WMS turns booked stock into `fetchPod` trips. Restocking
  empty bins is a placeholder until inbound arrives in M9.
- Metrics live in the state, so they are part of the hash: a change to what is counted changes
  the hash even when the warehouse behaves the same.
- Finished tasks leave the task table; their history lives only in the event log.
- Events from systems are stamped `now + 1`, the tick they produce, while command events
  carry the boundary they were applied at.
- Idle robots park off the highway. A robot below `chargeThreshold` finishes a trip it is
  carrying before charging. One that empties its battery gets a battery fault: a technician
  walks out and recharges it, and it hands back its task meanwhile unless it has a pod on board.
