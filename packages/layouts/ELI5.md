<!-- eli5:generated commit=b104908 -->
# layouts

Draws the warehouse floor: which grid cells hold pods, where robots may drive, and where the
stations and chargers are.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Used by [sim-core](../sim-core/ELI5.md), which turns a layout into stations, chargers,
  pods and robots when a run starts, and by `tools/headless`, which picks a preset by name.
  The web page uses only the preset's floor size so far.
- Relies on nothing else in the repo, and uses no randomness: the same options always draw
  the same floor.

## What's inside

- `index.ts`: the `small`, `medium` and `large` presets (size, stations, chargers, how full
  the storage is) and helpers to get their size or generated layout.
- `layout.ts`: the layout model, the tote goods-to-person generator and the validator.

## `layout.ts`

The floor is a grid stored row by row, with `z = 0` at the north edge. Each cell has one
zone: storage, highway, queue, station, charger, pack/ship or blocked. The generator puts
chargers along the north edge, then blocks of storage two pods wide (so every pod touches an
aisle), with a highway around them. Queue lanes and pick stations sit along the south edge
and pack/ship in the south-east corner. `podDensity` leaves some storage cells empty, so
robots have somewhere to put pods back.

`validateLayout` explores the floor from the first station, walking only through cells a
robot carrying a pod could cross. It reports any station or charger it can't reach and any
pod with no reachable neighbour.

## Gotchas

- Robots may drive under pods only when they carry nothing, so storage cells are left out of
  the walk the validator does.
- Pod lists are in row-major order, and sim-core gives pods their IDs in that order. Changing
  the generator changes which pod gets which ID.
