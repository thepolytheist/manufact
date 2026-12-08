<!-- eli5:generated commit=5b54226 -->
# Facilities

The kinds of warehouse the engine can run. Each is a module that says what the floor holds,
how it starts and what happens on it each tick; the clock, random streams, planner, motion,
charging and faults underneath are shared.

## Where it fits

- Up one level: [sim-core](../../ELI5.md). `createSim({ facility })` picks a module, and
  `facilityOf(state)` finds a running one's. A state names its facility only when it isn't
  tote goods-to-person, so tote runs, their hashes and their replays are unchanged.
- The floors come from [layouts](../../../layouts/ELI5.md): `generateToteG2P`, `generatePalletShip`
  or `generateCongestion`.
- `packages/protocol` checks each facility's floor and settings in a scenario,
  [packages/runner](../../../runner/ELI5.md) builds each one's views, and the
  [web app](../../../../apps/web/ELI5.md) draws each one's own scene layers.

## What's inside

- `index.ts`: `FACILITIES`, every module by kind, and `facilityOf`.
- `tote.ts`: tote goods-to-person, the engine's original flow, assembled from the systems in
  `../systems` in their usual order. See the [order flow](../orders/ELI5.md).
- `pallet.ts`: pallet shipping, a cross-dock with a case buffer (below).
- `congestion.ts`: the congestion demo, a floor packed with robots for watching the planner
  (below).
- `../facility.ts` (one level up): the `FacilityModule` contract: its entity tables, the
  settings it reads and its defaults, `seedProblem` and `seed`, its systems in tick order, and
  `createMetrics` and `recordMetrics`.

## `pallet.ts`

Forklifts are the engine's robots and pallets are its pods, so routing, charging, allocation,
deadlock recovery and robot faults work as on a tote floor. A pallet move is a `movePallet`
task: fetch the pallet, carry it to a dock or station, set it down.

1. `inbound`: trucks arrive at random (`inboundTrucksPerHour`) with single-SKU pallets chosen
   to keep the buffer stocked, wait in a yard of at most three, and back onto a free inbound
   door. Forklifts take each pallet to a depalletizer; an emptied trailer leaves.
2. Store orders arrive as on a tote floor (`generateOrders`), with cases per SKU as lines.
3. `palletWms`: releases an order to a free palletizer once the buffer holds its cases, books
   them, starts an empty pallet there, and sends finished pallets to an outbound trailer.
4. `depalletize`: puts a pallet's cases on the conveyor one at a time, while the conveyor and
   buffer have room; an emptied pallet is cleared from the station.
5. `conveyor` and `retrieve`: cases ride to the buffer, and the buffer sends each palletizer's
   order its booked cases.
6. `palletize`: stacks each case; a complete order is `staged`.
7. `docks`: outbound trailers come on a schedule, take staged pallets (`loaded`) and leave;
   the orders aboard ship then, late if past their cutoff. A trailer's size is fixed from
   `trailerPallets` when it docks, so a change to that setting waits for the next trailer.

## `congestion.ts`

Every open cell but `freeCells` holds a robot. The primary robot (the lowest ID, so it plans
first) shuttles between the chargers at the two ends of the middle row; the others shuttle to a
random charger on the far side, north or south. That's all that happens: no orders, pods or
battery drain.

1. `shuttle`: a robot resting on its goal charger pauses `dwellMs` (`busyUntil`), then finishes
   its `shuttle` task and gets the next, to the other side. The task's phase is `toCharger`, so
   `goalsFor` hands the planner its charger as on any floor.
2. `planPaths`, `resolveDeadlocks` and `move`: the shared ones, unchanged.
3. `recordMetrics`: the planning metrics (`metrics.planning`). The planner counts its own work
   through `PlanContext.stats`; this adds waiting time, stuck robots, deadlocks, and each trip's
   time against its free-flow time, worked out when the trip starts by planning it on an empty
   reservation table.

## Gotchas

- Pallet-only tables (trailers, cases, the buffer), settings and metrics exist only on a
  pallet run; on a tote run they are absent, not empty, which is what keeps tote hashes still.
- A jammed conveyor (`conveyorJam`) stops depalletizing, the belt and retrieval; cases on it
  wait. A `damagedCase` is written off at the palletizer and its line books another case.
- `stationDown` also takes depalletizers and palletizers; the tote-only item faults and
  `inventoryDiscrepancy` are refused on a pallet floor, which keeps no inventory records.
- The pallet defaults (`PALLET_DEFAULTS`) change some tote settings: fewer robots, a smaller
  catalog, fewer and bigger orders, and forklift speeds and lift times.
- A pallet's home becomes its destination when it is lifted, so a dropped pallet goes there,
  never back onto a door the next pallet may already hold, and the put-back finishes its move.
  An outbound door loads every pallet standing on it in one tick, so a pallet set back down
  there is loaded, not sent off again.
- `updateSettings` refuses a key the run's facility doesn't list in `settingKeys`, so a tote run
  never holds pallet settings and a pallet run never holds tote-only ones.
- On a congestion floor deadlock recovery finds stuck robots and cycles but can't help. It
  moves a blocker only if it has no task, and breaks a cycle by taking a robot's task away, but
  both send that robot to a free parking spot and this floor has none. The packed preset
  gridlocks within a minute or two, which is what the demo is there to show.
- A congestion floor runs no faults system, so it refuses fault commands instead of recording
  faults that would never happen.
- Planning metrics live only on congestion runs (`metrics.planning` is absent elsewhere), so
  counting planner work leaves tote and pallet hashes alone.
