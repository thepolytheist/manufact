<!-- eli5:generated commit=b104908 -->
# sim-core

The simulation engine: it holds everything that exists in the warehouse and moves it forward
in fixed time steps, the same way every time for the same inputs.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Relies on [layouts](../layouts/ELI5.md) for the floor plan it builds the starting world
  from.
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
  whole number of ticks.
- `rng.ts`: the seeded random number generator, with named streams such as `'inventory'`.
- `model.ts`: the entity types (robots, pods, SKUs, orders, totes, stations, chargers,
  faults) and the `World`, one table per kind.
- `store.ts`: those tables: plain objects keyed by numeric ID.
- `seed.ts`: builds the starting world from a layout. The stock fill is random for now; M3
  replaces it with real slotting.
- `commands.ts` and `intake.ts`: what a command can be, how one is checked, and how it is
  applied and recorded.
- `events.ts`: the append-only event log, with per-entity timelines and subscribers.
- `hash.ts`: a hash of the state that ignores object key order.

## Bridges

**Outside world → sim (commands):** callers never change `state` directly. `enqueue`
validates a command and holds it until the next tick boundary. There, `intake.ts` applies it
and appends `{ tick, seq, command }` to `state.commands`. Passing that list back as
`createSim({ replay })` re-applies each command at its recorded tick, which is how a run is
reproduced.

**Sim → observers (events):** systems call `events.emit`, and subscribers (later, the worker
forwarding to the page) see each event as it happens. Events are a record, not state: they
are left out of the state hash.

## Gotchas

- Lint rules ban wall clocks, `Math.random`, timers and Node APIs in `src/`. Randomness
  must come from a named stream (`stream(state, name)`), so adding draws in one system
  doesn't change the numbers another system gets.
- Table iteration order is by ID because JavaScript lists integer object keys in ascending
  order. Don't switch tables to `Map` without keeping that guarantee.
- `pause`, `resume` and `setSpeed` only queue commands: the change shows up at the next
  `step` or `advance`, not immediately.
- No systems run inside a tick yet; `step` applies commands and counts ticks. Movement,
  orders and charging slot into that loop from M2.
