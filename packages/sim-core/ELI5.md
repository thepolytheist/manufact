<!-- eli5:generated commit=8554a7f -->
# sim-core

The simulation engine: it holds everything that exists in the warehouse and moves it forward
in fixed time steps, the same way every time for the same inputs.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Relies on [layouts](../layouts/ELI5.md) for the floor plan it builds the starting world
  from.
- Robots find their way with [nav](src/nav/ELI5.md): the move graph, the reservation
  timetable and the path planner.
- Used by `tools/headless` (runs it in Node and prints a summary), by `packages/protocol`
  (which reuses its command types), and by the repo test `test/determinism.test.ts`. The web
  page only reads its version number for now; in M4 a Web Worker will run it.

A run is `createSim({ seed, layout, settings })`. From then on, the only ways in are commands
(`enqueue`) and time (`step` or `advance`). The ways out are the state, its hash and the
event log.

## What's inside

- `index.ts`: `createSim` ties the pieces together and defines `SimState`, the whole run as
  plain JSON (seed, settings, clock, random-stream positions, world, applied commands).
- `clock.ts`: the tick counter, pause and speed. `TickPacer` turns real elapsed time into a
  whole number of ticks without losing any to rounding.
- `rng.ts`: the seeded random number generator, with named streams such as `'inventory'`.
- `model.ts`: the entity types (robots, pods, SKUs, orders, totes, stations, chargers,
  faults, tasks) and the `World`, one table per kind.
- `settings.ts`: fleet size, robot speeds, battery rates, the allocator name and the demand
  rate, with the ranges `updateSettings` checks against.
- `store.ts`: those tables: plain objects keyed by numeric ID.
- `seed.ts`: builds the starting world from a layout and checks there is a parking spot for
  every robot (chargers don't count: a robot done charging needs somewhere to go). The stock fill is random for now; M3 replaces it with real slotting.
- `systems/`: what happens inside a tick, in a fixed order: placeholder demand, the charging
  policy, allocation, task progress, path planning, deadlock recovery, motion, then charging
  energy. Each turns the state at tick `now` into the state at `now + 1`.
- `tasks/`: tasks (fetch a pod, charge, park, yield) and their phases, the `TaskAllocator`
  strategy (greedy nearest idle robot by default) and the parking spots: storage cells that
  are no pod's home and that an empty robot can reach and leave.
- `robots/kinematics.ts`: speed profiles, turn and lift times, and battery drain.
- `nav/`: see its guide above.
- `commands.ts` and `intake.ts`: what a command can be, how one is checked, and how it is
  applied and recorded.
- `events.ts`: the append-only event log, with per-entity timelines and subscribers.
- `hash.ts`: a hash of the state that ignores object key order.
- `json.ts`: copy and deep-freeze helpers, so stored commands and events belong to the sim.

## Bridges

**Outside world → sim (commands):** callers never change `state` directly. `enqueue`
validates a command, keeps its own copy and holds it until the next tick boundary. There,
`intake.ts` applies it and appends `{ tick, seq, command }` to `state.commands` before
emitting `CommandApplied` and any events the command caused, so a subscriber always sees a log
that explains the state. Passing that
list back with the run's original options, as `createSim({ seed, tickMs, layout, settings,
replay })`, re-applies each command at its recorded tick, which is how a run is reproduced. End a replay with `flush()`: it applies commands recorded at the
last tick (a closing pause, say) without running another tick. `replayRemaining` says how
much of the log the run has not reached yet.

**Sim → observers (events):** systems call `events.emit`, and subscribers (later, the worker
forwarding to the page) see each event as it happens. Events are a record, not state: they
are left out of the state hash. The log stores frozen copies, so a subscriber can't change
history. A subscriber that throws can't break the sim either: the others still run, and
`step`, `advance` or `flush` throws the errors together as a `SubscriberError` once the state
is consistent. Its `result` says what the call did, so a frame is never sent twice. A subscriber
can't step the sim itself (those calls throw), but it can `enqueue`: the command waits for the
next tick boundary.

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
- During a replay the log already holds every command. A subscriber that enqueues in
  reaction to events would add them a second time, so don't. Making replay the only source
  of commands is M7 work (#47).
- Work comes from placeholder demand (`systems/demand.ts`): random "bring pod P to station
  S" trips at `podVisitsPerHour`. M3's orders replace it.
- Finished tasks leave the task table; their history lives only in the event log.
- Events from systems are stamped `now + 1`, the tick they produce, while command events
  carry the boundary they were applied at.
- Idle robots park off the highway. A robot below `chargeThreshold` finishes a trip it is
  carrying before charging. One that empties its battery is faulted and hands back its task,
  unless it has a pod on board: that waits for M5's rescue.
