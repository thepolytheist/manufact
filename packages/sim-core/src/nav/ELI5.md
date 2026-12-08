<!-- eli5:generated commit=5b54226 -->
# nav

How robots find their way across the floor without ever bumping into each other: a map of
legal moves, a timetable of who holds which cell when, and a planner that books a route
through that timetable.

## Where it fits

- Up one level: [sim-core](../../ELI5.md).
- Reads the lane directions the [layouts](../../../layouts/ELI5.md) package puts on every
  cell (`Layout.ways`).
- Used by the planning and deadlock systems in `../systems/` (`planning.ts`, `deadlock.ts`)
  and by task progress in `../tasks/progress.ts`, which says where each robot has to go.
  Move timings come from `../robots/kinematics.ts`.
- `createSim({ planner })` can swap in another `PathPlanner`; the systems only use the
  interface.

## What's inside

- `graph.ts`: which moves are legal from a cell. A robot carrying a pod can't drive under
  other pods, so it may enter storage only at the cell it is delivering to (the `dropAt` in
  its `Mode`). `route` is a plain breadth-first search that ignores other robots unless told
  which cells to avoid; the deadlock system uses it to see who is in the way and where a
  robot can get out to.
- `plan.ts`: a `Plan` is plain JSON with absolute ticks: a list of turns and straight runs,
  starting and ending at rest. `occupancy` lists the cells a plan holds and when; `poseAt`
  says where the robot is at a given tick. (`../robots/pose.ts` does the same at fractional
  ticks, for drawing.)
- `reservations.ts`: the timetable. For each cell, the stretches of time robots hold it, and
  the free gaps between them (safe intervals).
- `planner.ts`: `CooperativeAStar`, the first `PathPlanner`, with search limits. Before
  searching, it checks with `route` whether the goal can be reached at all past robots that
  will be resting in the way by the time this one could get there; if not, it skips the
  search. On a crowded floor most of the planning time used to go on searches that were bound
  to fail.
- `planner.ts` also counts its work when the caller passes `stats` in the `PlanContext`
  (`PlanStats`): calls, plans found, searches, each failed search's reason (start cell taken,
  goal held, walled off by the prune, expansion limit, nothing left to search) and nodes
  expanded. Counting never changes a plan. Only congestion floors pass it.
- `heap.ts`: a priority queue whose ties break by insertion order, so searches give the
  same answer on every engine.

## How a plan is made

Robots plan one at a time, in ID order. Each searches over (cell, heading, free time window)
for the earliest arrival at one of its goals, avoiding every hold already booked, and then
books its own plan before the next robot searches. A straight run waits at its start until
every cell it passes is free, so waiting is folded into the move. If that earliest arrival
lands in a free stretch that ends, the search also tries leaving later, so the robot can
arrive after the cell's next visitor has gone.

A cell is held from the moment the robot leaves the previous cell's centre until it reaches
the next one. Consecutive holds overlap, which rules out two robots swapping cells as well
as two robots sharing one.

## Gotchas

- A goal only counts if the robot can stay there with nothing booked afterwards. Every plan
  ends in a safe rest, and that is what keeps all plans conflict-free. It is also why robots
  never rest on a highway.
- The reservation table is not saved in the state. It is rebuilt from the robots' plans
  whenever planning runs, so a reloaded snapshot plans the same way.
- Hitting a search limit counts as "no path". The robot waits and retries; the planning
  system backs off, and the deadlock system steps in after a while.
