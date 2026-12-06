<!-- eli5:generated commit=51af5cc -->
# Order flow

How a customer order becomes a shipped box: orders arrive, the warehouse system books stock and
sends pods to stations, pickers fill totes, and packers check them before a carrier takes them
away. This folder holds the shared pieces; the systems that drive each step live next door in
`../systems/`.

## Where it fits

- Up one level: [sim-core](../../ELI5.md).
- Pod trips are ordinary robot tasks (`fetchPod`), so the robots, planner and allocator from M2
  carry them out unchanged; see [nav](../nav/ELI5.md) for how robots get there.
- The stock it books and picks was laid out at seeding (`../seed.ts`), by popularity.
- `../metrics.ts` counts what happens here: throughput, cycle time, picks per pod visit.

An order moves through `pending → allocated → picking → packing → shipped`, or ends in
`exception` when the pack scan finds the tote wrong. It turns `picking` when a station starts
its first pick, and `packing` once the last is done. Each step is an `OrderStatusChanged` event.

## What's inside

- `popularity.ts`: how popular each SKU is. SKU 1 sells most; weight falls as 1 / rank^skew.
  Seeding uses it to put popular SKUs on more pods, and the generator to pick SKUs for lines.
- `sample.ts`: the random draws for line counts, units and service times.
- `lifecycle.ts`: status changes (always evented) and `applyPick`, which moves units from a
  bin into a tote and frees the order's slot once everything is picked.

The systems, in the order a tick runs them:

- `systems/orders.ts`: new orders arrive at `ordersPerHour`, with lines, units, a priority and
  a cutoff. Each line gets a different SKU while any is left.
- `systems/wms.ts`: releases the most urgent orders that stock can cover to a station with a
  free slot, books their units against inventory records, gives each a tote, and puts each pick
  on a pod trip. A trip still heading to, or standing at, the same station takes on more picks,
  so one pod visit can serve several orders, including orders released in the same tick.
- `systems/stations.ts`: the picker at each station, human or robotic arm, works through the
  pod's picks one at a time, then sends the pod home.
- `systems/packing.ts`: totes ride the conveyor, queue for a packer, get scanned against their
  order, and wait for the next carrier.
- `systems/restock.ts`: refills empty bins after a delay. A stand-in until inbound (M9). If a
  bin is still full while its record says empty, it counts the bin and fixes the record instead.

## Bridges

**Orders → robots:** the WMS never moves a robot. It creates `fetchPod` tasks with a list of
picks, and the allocator gives them to robots like any other task. When a robot reaches the
station, the stations system takes over until the picks are done.

## Gotchas

- Two views of stock: the inventory record is what the system believes, the bin is what is
  physically there. `reserved` on a record is units promised to released orders. Picking
  records the booked units even when a human miscounts or an arm gives up, so the tote and the
  bin can drift from the records until the pack scan (and M5's cycle counts) catch it.
- Orders in `exception` stay there for now; re-picking and the exception station arrive in M5.
- A robot that faults while carrying a pod keeps its trip until M5's rescue. The WMS adds no
  picks to that trip and books none of that pod's stock meanwhile.
- The generator makes at most one order per tick, so on a sim with a floor `ordersPerHour` is
  refused above `3,600,000 / tickMs`.
- Only `+ − × ÷` and `√` are used in the draws, because every JavaScript engine computes those
  identically; that is why `skuSkew` must be a multiple of 0.5.
- An order that stock can't cover waits as `pending` while later orders are released past it.
- Carriers leave every `shipIntervalMs`, so shipped-order throughput moves in steps; the
  lines-per-hour figure is the smoother measure. Both count by the minute: the current minute
  plus the 59 before it, rated over that span.
