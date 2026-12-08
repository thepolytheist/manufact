<!-- eli5:generated commit=5b54226 -->
# layouts

Draws the warehouse floor: which grid cells hold pods, where robots may drive, and where the
stations and chargers are.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Used by [sim-core](../sim-core/ELI5.md), which turns a layout into stations, chargers,
  pods and robots when a run starts and whose [nav](../sim-core/src/nav/ELI5.md) code
  plans routes along its lanes, and by `tools/headless`, which picks a preset by name.
  The [web app](../../apps/web/ELI5.md) draws each cell's zone as a coloured floor tile.
  `packages/protocol`'s scenario holds a generator's options as a custom floor, starting
  from a preset, and checks them with `toteG2PProblem` or `palletShipProblem`.
- Relies on nothing else in the repo, and uses no randomness: the same options always draw
  the same floor.

## What's inside

- `index.ts`: the `small`, `medium` and `large` presets (size, stations, chargers, how full
  the storage is) and helpers to get their size or generated layout.
- `layout.ts`: the layout model, the tote goods-to-person generator, lane directions, a
  text format for hand-drawn test floors (`parseLayout`) and the validator. `FLOOR_LIMITS`,
  `maxStations`, `maxChargers` and `toteG2PProblem` say which generator options are allowed
  and, if not, why, so the settings panel can explain a bad floor before building it.
- `pallet.ts`: the pallet shipping floor (`generatePalletShip`, its `small` and `medium`
  presets and `palletShipProblem`): dock doors along the south wall (inbound west, outbound
  east), depalletizers and palletizers along the north wall, a highway ring, parking and
  chargers, and the case buffer in the middle. Its stations use the same U-shaped pockets as
  pick stations, and the floor is checked by the same `validateLayout`. The pallet-only parts
  of the layout (`layout.pallet`) are absent from a tote floor.
- `congestion.ts`: the congestion demo floor (`generateCongestion`, presets `packed` and
  `small`, `congestionProblem`, `congestionRobots`): an open square of storage cells with no
  pods, a charger row on the north and south edges and a charger at each end of the middle row.
  Every drivable cell may move to any drivable neighbour. `layout.congestion` names the middle
  row, which chargers are on which side, and how many open cells start empty (`freeCells`).
  Sides run from 5 to 40 cells.

## `layout.ts`

The floor is a grid stored row by row, with `z = 0` at the north edge. Each cell has one
zone: storage, highway, queue, station, charger, pack/ship or blocked. The generator puts
chargers along the north edge, then blocks of storage two pods wide (so every pod touches an
aisle), with a highway around them. Queue lanes and pick stations sit along the south edge
and pack/ship in the south-east corner. `podDensity` leaves some storage cells empty, so
robots have somewhere to put pods back.

Every cell also lists the directions a robot may leave it by (`ways`, a bitmask N/E/S/W),
which makes the highways one-way. The outer ring runs counter-clockwise, the lanes inside it
alternate direction, and each station is a U-turn: robots queue down into it and leave by
a lane next to it. Side moves let robots step between a highway and the storage or charger
cells beside it.

`parseLayout` reads a small grid of two-character cells (a zone letter plus a direction,
such as `H>` or `S.`), so tests can draw exact floors.

`validateLayout` follows the one-way moves a robot carrying a pod may make. It checks that
every such cell can reach every other and get back, that every pod has a way in and out, and
that every station and charger is reachable.

## Gotchas

- Robots may drive under pods only when they carry nothing, so the validator walks only
  non-storage cells and then checks each pod against its neighbours.
- Each station takes two columns (queue in, exit out) along the south edge, so a narrow
  floor fits fewer stations than you might expect; the generator says how many fit.
- Pod lists are in row-major order, and sim-core gives pods their IDs in that order. Changing
  the generator changes which pod gets which ID.
- Treat a layout as read-only once built: sim-core caches parking spots and the move graph per
  layout object, so editing one in place leaves those stale. Build a new layout instead.
- The pack/ship area (`packShip`) is where sim-core puts its pack stations and shipping dock.
  Robots never drive there; totes reach it on a modelled conveyor.
