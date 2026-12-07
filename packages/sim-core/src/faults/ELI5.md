<!-- eli5:generated commit=5972a7b -->
# Faults

How things break and get fixed. Robots stall, pods fall off, stations go down and items get
mixed up; each fault is noticed, someone or something fixes it, and the time that took is the
repair time (MTTR) the metrics report.

## Where it fits

- Up one level: [sim-core](../../ELI5.md).
- Faults come from the `injectFault` command (the inspector's menu, a test, a replayed log) or
  from background rates in the settings, which are all 0 by default. `resolveFault` ends one at
  once, as a technician's "fixed" button would.
- They reach into the rest of the engine at a few fixed points: planning slows a slow robot and
  walls off a dropped pod's cell ([nav](../nav/ELI5.md) treats it like a robot resting there),
  the WMS and allocator skip what is out of service, and picking and packing feed item faults
  into the [order flow](../orders/ELI5.md)'s problem-solve desk.
- The [web app](../../../../apps/web/ELI5.md) shows them: a faults panel, red markers, the
  inject menu and technicians walking out.

Every fault lives in the `fault` table and moves one way:

`scheduled → active → detected → recovering → resolved`

Scheduled faults wait for their `atTick`. Active ones have taken effect but nobody knows yet.
Detected ones are known and wait for a fix. Recovering ones are being fixed. Resolved faults
stay in the table, so MTTR and the panel's history can read them.

## What's inside

- `catalog.ts`: the twelve fault types, what each can hit, its label and description, whether
  it needs a technician and how long the repair takes.
- `handlers.ts`: the hooks a type can implement: `problem` (why it can't hit this target now),
  `apply`, `detect`, `onDetected`, `recoveryMs`, `recover` and `site` (where a technician walks
  to). A type that leaves a hook out gets a plain default.
- `index.ts`: the `faults` system, run each tick right after new orders arrive and before the
  WMS. It draws background faults, starts due ones, checks for detection, sends the nearest free
  technician to the oldest fault that needs one, and finishes repairs. Technicians walk in
  straight Manhattan lines at 1.2 m/s, off the robots' grid, so they never block a robot.
- `robot.ts`: motor stall, localization loss and comms loss stop a robot at its next rest;
  slow robot and battery fault degrade it. A battery that runs flat becomes a battery fault.
- `physical.ts`: a dropped pod lies where it fell until a technician carries it home; a station
  that is down hands its open orders to the pick stations with free put-wall slots, as many as
  fit, and its pod trips follow them. Orders with nowhere to go wait for the repair.
- `items.ts`: mispick, wrong quantity, mislabeled item and arm grasp failure spoil a station's
  next pick; inventory discrepancy makes units vanish from a bin, and a pick that finds the bin
  short starts a cycle count.

## Bridges

**Faults → the problem-solve desk:** an item fault is noticed when the order's pack scan fails.
The tote goes to the desk (an `exception` station), which writes off the wrong units and keeps
the rest. If the order is still short it goes back to `pending` with high priority and only the
missing units are picked again; the new tote is merged into the held one at the desk and
scanned again. The fault resolves when the order ships.

## Gotchas

- Stopping robot faults take hold only when the robot is at rest. The last cell of a plan is
  already held with no end, so a robot stopping there can't collide with anyone's existing plan.
- On a pallet floor `conveyorJam` and `damagedCase` join the catalog; the
  [facilities guide](../facilities/ELI5.md) says what they do.
- One fault per robot, pod or station at a time, except item faults, which queue on a station
  and are used up one per pick.
- Background draws use their own `'faults'` random stream and skip the draw when a rate is 0,
  so a run with faults off draws exactly the same numbers as before faults existed.
- A dropped pod's cell is walled off from the drop. Robots whose plans already cross it finish
  them (plans are never redrawn mid-move), but no plan made afterwards goes through it.
- An item fault starts recovering when its tote reaches the desk, and is resolved only when its
  order ships. An arm's grasp failure also spoils an order, but neither the desk nor shipping
  touches it: it is over when its technician has finished recalibrating.
- Units are never created or destroyed by a fault: bins + totes + shipped + written off + lost
  always equals the stock seeded plus the stock restocked. `items.test.ts` checks this.
- An injected fault whose target can no longer take it when it is due (a pod that was put down,
  say) is cancelled, and shows as resolved with `cancelled` set.
