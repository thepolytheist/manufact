#!/usr/bin/env python3
"""Create the Manufact labels, milestones and issues on GitHub.

Usage: python3 scripts/create_backlog.py [owner/repo]
Requires an authenticated `gh` CLI with issues write access. Run once: it does not
check for existing milestones or issues.
"""
import json, subprocess, sys

REPO = "repos/" + (sys.argv[1] if len(sys.argv) > 1 else "thepolytheist/manufact")
FOOTER = ""
ELI5 = ("Refresh ELI5 guides",
        "Run the eli5 skill in refresh mode on committed code once this milestone's other issues are merged, so the `ELI5.md` guides match what changed.",
        ["Code for this milestone is committed before the run",
         "`/eli5 refresh` run; new subsystems from this milestone considered for new guides",
         "eli5 `scripts/check.sh --eli5-only .` passes"],
        ["docs"])


def api(method, path, payload):
    r = subprocess.run(["gh", "api", "-X", method, path, "--input", "-"],
                       input=json.dumps(payload), capture_output=True, text=True)
    if r.returncode != 0:
        print("ERR", path, payload.get("title") or payload.get("name"), r.stdout, r.stderr, file=sys.stderr)
        return None
    return json.loads(r.stdout)


LABELS = {
    "infra": ("5319e7", "Tooling, CI, build, repo setup"),
    "sim-core": ("0e8a16", "Deterministic simulation engine"),
    "orchestration": ("1d76db", "WMS, task allocation, path planning"),
    "ui": ("fbca04", "Web app, 3D scene, panels"),
    "faults": ("d93f0b", "Fault injection and recovery"),
    "docs": ("0075ca", "Documentation and ELI5 guides"),
    "agent-ready": ("c5def5", "Agent readiness (thepolytheist/agent-ready)"),
    "stretch": ("bfdadc", "Stretch goal"),
    "future": ("ededed", "Later facility types"),
}

MILESTONES = [
    ("M0: Foundation & agent readiness", "Monorepo scaffold, tooling, CI, agent instructions; agent-ready grade A gate.", [
        ("Scaffold pnpm monorepo",
         "Create the workspace layout from the architecture: `packages/{sim-core,protocol,layouts}`, `apps/web`, `tools/headless`. TypeScript project references, Biome for lint/format, Vitest.",
         ["`pnpm install` works from a clean clone", "`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` exist at the root and pass",
          "Node pinned via `.nvmrc` and `packageManager`; `pnpm-lock.yaml` committed", "At least one real test per package"],
         ["infra", "agent-ready"]),
        ("Agent instructions and contributor docs",
         "Add `AGENTS.md` (canonical) with install/dev/test/typecheck/lint commands, repo map, sim-core determinism rules and branch/PR conventions; `CLAUDE.md` pointing to it; `CONTRIBUTING.md`; `.env.example`; README setup section.",
         ["`AGENTS.md` > 300 chars, < 40 KB, names the build and test commands", "README has a Setup section", "`.env.example` committed (documents that no variables are required yet)"],
         ["docs", "agent-ready"]),
        ("Pre-commit hook",
         "Add `.githooks/pre-commit` running Biome on staged files and a typecheck; enable it with a `prepare` script setting `core.hooksPath`.",
         ["Hook installed automatically on `pnpm install`", "A lint error blocks the commit"],
         ["infra", "agent-ready"]),
        ("CI workflow with agent-ready gate",
         "GitHub Actions: install (frozen lockfile), lint, typecheck, test, build, then run the agent-ready release tarball with `--min-grade A`.",
         ["CI runs on push and PR", "agent-ready reports grade >= A on the default branch", "Failing tests fail the run"],
         ["infra", "agent-ready"]),
        ("PR/issue templates and dependabot",
         "Add `.github/pull_request_template.md`, issue templates (bug, feature), `CODEOWNERS` and `dependabot.yml` (npm + GitHub Actions).",
         ["Templates appear when opening issues/PRs", "Dependabot config validates"],
         ["infra", "agent-ready"]),
        ("Architecture document",
         "Write `docs/architecture.md` describing packages, sim loop, systems order, worker protocol, rendering approach, fault model, replay and extensibility.",
         ["Linked from README and AGENTS.md"],
         ["docs"]),
        ("Deploy web app to GitHub Pages",
         "Workflow that builds `apps/web` and publishes to Pages on pushes to the default branch.",
         ["Pages URL serves the app", "Vite `base` configured for the repo path"],
         ["infra"]),
    ]),
    ("M1: Sim core skeleton", "Deterministic engine foundations and headless runner.", [
        ("Fixed-step clock and seeded PRNG",
         "Sim clock with fixed timestep (default 100 ms), speed multiplier, pause and single-step. Seeded PRNG (pcg32 or similar) with named sub-streams. Biome/lint rule (or test) banning `Math.random` and `Date` in sim-core.",
         ["Same seed gives the same random sequence", "Stepping N ticks advances sim time exactly N * dt", "Banned APIs are flagged"],
         ["sim-core"]),
        ("Entity store and domain model",
         "ECS-lite store with stable, ordered ID iteration. Types for Robot, Pod (faces/bins), Slot, SKU, InventoryRecord, Order/OrderLine, Tote, Station (pick/pack/ship/exception), Charger, Fault.",
         ["State is fully serializable to JSON and back", "Iteration order is deterministic"],
         ["sim-core"]),
        ("Event bus and event log",
         "Typed domain events (OrderCreated, PodAssigned, RobotArrived, ItemPicked, FaultInjected, OrderShipped, ...) emitted by systems, recorded in an append-only log, queryable per entity.",
         ["Events carry tick and entity references", "Per-entity timeline query works"],
         ["sim-core"]),
        ("Command intake",
         "UI/user commands (settings change, fault injection, pause, speed) are queued and applied at tick boundaries, and recorded so runs are replayable.",
         ["Commands applied at a deterministic tick", "Command log is serializable"],
         ["sim-core"]),
        ("Layout model and tote G2P layout generator",
         "Grid layout model with zones (storage, highway, station queue, charger, pack/ship). Generator parameterized by size, pod density, number of stations/chargers; presets (small, medium, large).",
         ["Generated layouts are valid (every pod cell reachable, stations connected)", "Presets load in tests"],
         ["sim-core"]),
        ("Headless runner and determinism test",
         "`tools/headless` CLI: run a scenario for N sim-hours and print metrics/state hash. Test: same seed + command log gives identical state hash across runs.",
         ["`pnpm headless --preset small --hours 1` runs", "Determinism test in CI"],
         ["sim-core", "infra"]),
        ("First ELI5 run and upkeep block",
         "Run the eli5 skill on the repo once M1 code is committed, and add the eli5 upkeep block to `AGENTS.md`.",
         ["Generated `ELI5.md` files for root and main subsystems", "`AGENTS.md` has exactly one `<!-- eli5:begin -->` block", "eli5 `check.sh --eli5-only .` passes, ideally as a CI step"],
         ["docs"]),
    ]),
    ("M2: Movement & orchestration", "Robots move pods around the grid without collisions.", [
        ("Grid graph with one-way highways",
         "Build the navigation graph from the layout: storage cells, highway lanes with direction, station queue lanes, charger cells.",
         ["Graph respects lane directions", "Unit tests on small hand-built layouts"],
         ["orchestration"]),
        ("Cooperative A* with reservation table",
         "Space-time A* over the grid graph with a reservation table (cells and edges over time), behind a `PathPlanner` interface. Includes deadlock detection and replanning.",
         ["No two robots occupy the same cell or swap across an edge in the same tick", "Deadlocks detected and resolved by replanning/yielding"],
         ["orchestration"]),
        ("Robot kinematics and battery model",
         "Per-robot params: max speed, acceleration, turn time, lift/lower time. Battery drain per distance/lift; idle drain.",
         ["Travel times match kinematic model in tests", "Battery decreases with work"],
         ["sim-core"]),
        ("Task model and greedy allocator",
         "Task types (fetch pod -> station queue -> return pod, charge, rescue) and a `TaskAllocator` strategy interface with a greedy nearest-idle implementation.",
         ["Allocator swappable via interface", "Idle robots pick up tasks"],
         ["orchestration"]),
        ("Charging behavior",
         "Robots below a threshold battery finish or hand off their task and go to a free charger; configurable thresholds.",
         ["No robot runs out of battery in a 4 sim-hour headless run with default settings"],
         ["orchestration"]),
        ("Planner property tests",
         "Randomized tests over many seeds and layouts asserting collision-freedom and progress (no permanent deadlock).",
         ["Runs in CI under a time budget"],
         ["orchestration", "sim-core"]),
        ELI5,
    ]),
    ("M3: Orders & fulfillment", "Orders are generated, picked, packed and shipped.", [
        ("Order generator",
         "Poisson arrivals at a configurable rate, lines-per-order distribution, Pareto SKU popularity, priorities and cutoff times.",
         ["Generated distributions match settings statistically in tests"],
         ["sim-core"]),
        ("Inventory and slotting",
         "SKU catalog, pod bins, initial slotting (popular SKUs spread across pods), inventory records with system vs physical quantity.",
         ["Every SKU is stocked somewhere", "Inventory decrements on pick"],
         ["sim-core"]),
        ("WMS: release, allocation, pod selection, station assignment",
         "Release orders, allocate inventory to lines, choose pods to minimize trips (batch lines across orders at a station), assign stations and totes.",
         ["Orders progress pending -> allocated -> picking", "Pod reuse across orders at the same station is observable in metrics"],
         ["orchestration"]),
        ("Pick stations: human or robotic arm per station",
         "Station config per station: human picker (pick time distribution, error rate) or robotic arm (cycle time, grasp-failure rate). Queue of arriving pods.",
         ["Both station types work in the same run", "Picks emit ItemPicked events"],
         ["sim-core"]),
        ("Tote flow: pack verify and ship; order lifecycle",
         "Totes move to pack, items are barcode-verified against the order, orders ship. Full lifecycle states including `exception`.",
         ["Orders reach `shipped` in a headless run", "Lifecycle transitions are evented"],
         ["sim-core"]),
        ("Metrics system",
         "Rolling throughput (lines/h, orders/h), order cycle time, robot utilization, station idle time, fault MTTR.",
         ["Headless runner prints the metrics summary"],
         ["sim-core"]),
        ELI5,
    ]),
    ("M4: 3D visualization & inspection", "The warehouse in the browser; inspect robots and orders.", [
        ("Worker bridge and protocol",
         "Run sim-core in a Web Worker. Typed commands UI->worker; transferable Float32Array pose frames at ~20-30 Hz; low-frequency entity diffs and metrics.",
         ["Main thread stays responsive with 200 robots", "Protocol types shared from `packages/protocol`"],
         ["ui"]),
        ("R3F scene with instanced robots and pods",
         "Floor grid and zone colors, InstancedMesh for robots and pods, simple low-poly models, interpolation between frames.",
         ["60 fps target with 200 robots on a mid-range laptop", "Lifted pods move with robots"],
         ["ui"]),
        ("Cameras and control bar",
         "Orbit and top-down cameras, follow-robot mode; play/pause/step, speed, sim clock display.",
         ["Controls map to worker commands"],
         ["ui"]),
        ("Selection and inspector panel",
         "Raycast selection of robots, pods and stations; inspector shows state, task, path, battery and the entity's event timeline.",
         ["Clicking a robot opens its inspector", "Inspector updates live"],
         ["ui"]),
        ("Orders table and order detail",
         "Virtualized orders table with status filters; order detail with lines, pods, robots, station and timeline; highlight involved entities in 3D.",
         ["Filtering by status works on thousands of orders"],
         ["ui"]),
        ("Path and reservation overlays",
         "Toggleable overlays for planned paths and a reservation heatmap.",
         ["Overlays toggle without frame drops"],
         ["ui"]),
        ("Playwright smoke test",
         "E2E: app loads, sim runs, selecting a robot opens the inspector.",
         ["Runs in CI"],
         ["ui", "infra"]),
        ELI5,
    ]),
    ("M5: Fault injection & recovery", "Inject faults and watch the system detect and recover.", [
        ("Fault framework",
         "Fault catalog, manual and scheduled injection, probabilistic background faults, detection, exception states and recovery workflows. Faults are commands so they replay.",
         ["Fault lifecycle (injected -> detected -> recovering -> resolved) evented", "MTTR computed"],
         ["faults", "sim-core"]),
        ("Robot faults and rescue",
         "Stall/motor failure, localization loss, slow robot, battery fault, comms loss. Other robots reroute; a rescue task clears the robot.",
         ["Traffic routes around a dead robot", "Rescued robot's task is reassigned"],
         ["faults", "orchestration"]),
        ("Physical faults: dropped pod and station down",
         "Dropped pod blocks cells until cleared; station down reroutes queued pods to other stations.",
         ["Blocked cells removed from planning while blocked"],
         ["faults"]),
        ("Item faults and exception handling",
         "Mispick, wrong quantity, mislabeled item (label != SKU, caught at pack-verify scan), inventory discrepancy triggering cycle count. Exception station re-pick flow.",
         ["Mislabeled item routes the order to exception and it is eventually re-picked", "Cycle count corrects inventory"],
         ["faults"]),
        ("Fault UI",
         "Inject-fault menu in the inspector (context-specific faults), global fault panel with active/resolved faults, fault markers in the scene.",
         ["Every catalog fault is injectable from the UI"],
         ["faults", "ui"]),
        ELI5,
    ]),
    ("M6: Settings, scenarios & metrics UI", "Configure runs, save them, and analyze results.", [
        ("Scenario schema and settings panel",
         "zod schema for scenarios (layout, fleet, robot params, stations, order profile, fault probabilities, seed); settings panel bound to it.",
         ["Invalid values rejected with messages", "Settings changes apply as commands"],
         ["ui"]),
        ("Scenario save/load and presets",
         "Export/import scenario JSON; built-in presets.",
         ["Round-trip export/import gives an identical run"],
         ["ui", "sim-core"]),
        ("Metrics dashboard and CSV export",
         "Live charts for throughput, cycle time, utilization, faults; CSV export of metric time series and orders.",
         ["CSV opens cleanly in a spreadsheet"],
         ["ui"]),
        ELI5,
    ]),
    ("M7: Replay", "Record runs and scrub through them.", [
        ("Command log recording and periodic snapshots",
         "Record seed + command log; snapshot state every K sim-minutes.",
         ["Memory use bounded for multi-hour runs"],
         ["sim-core"]),
        ("Seek and replay scrubber",
         "Seek by loading the nearest snapshot and re-simulating; scrubber UI on the control bar.",
         ["Seeking to a tick gives the same state hash as a straight run"],
         ["sim-core", "ui"]),
        ("Replay bundle export/import",
         "Export `scenario.json` + `commands.jsonl` (+ optional snapshots) and load them back.",
         ["Imported replay reproduces the original run"],
         ["ui"]),
        ELI5,
    ]),
    ("M8: Desktop executable (stretch)", "Local app build.", [
        ("Tauri desktop shell",
         "Wrap the web build in Tauri; packaging for macOS, Windows, Linux via CI artifacts.",
         ["App launches and runs a scenario offline"],
         ["stretch", "infra"]),
        ("Optional native-side sim sidecar",
         "Run sim-core in a Node/Bun sidecar over the same protocol for larger fleets.",
         ["UI works unchanged against the sidecar"],
         ["stretch", "sim-core"]),
        ELI5,
    ]),
    ("M9: Box/pallet shipping facility (future)", "Second facility type.", [
        ("FacilityModule abstraction",
         "Refactor tote G2P into a `FacilityModule` (layout generator, entity types, systems, render components).",
         ["Tote G2P works unchanged through the module interface"],
         ["future", "sim-core"]),
        ("Pallet shipping center module",
         "Inbound docks, depalletizing, conveyors/sortation, palletizing, AGVs/forklifts, outbound docks.",
         ["Headless run ships pallets end to end"],
         ["future"]),
        ELI5,
    ]),
]

def fail(created):
    """Stop at the first failure. A rerun would duplicate what exists, so say what was made."""
    print("\nStopped: a request failed (see ERR above). Created so far:", file=sys.stderr)
    for kind, number, title in created:
        print(f"  {kind} #{number}: {title}", file=sys.stderr)
    print("Create the remaining items by hand or trim the script's data first; rerunning it as is duplicates them.", file=sys.stderr)
    sys.exit(1)


if __name__ == "__main__":
    created = []
    for name, (color, desc) in LABELS.items():
        # Labels may already exist (422); a missing label only drops it from issues, so carry on.
        api("POST", f"{REPO}/labels", {"name": name, "color": color, "description": desc})
    for title, desc, issues in MILESTONES:
        m = api("POST", f"{REPO}/milestones", {"title": title, "description": desc})
        if m is None:
            fail(created)
        num = m["number"]
        created.append(("milestone", num, title))
        for it_title, body, ac, labels in issues:
            text = body + "\n\n**Acceptance criteria**\n" + "\n".join(f"- [ ] {a}" for a in ac)
            text += "\n\nSee `docs/architecture.md` for context." + FOOTER
            i = api("POST", f"{REPO}/issues", {"title": it_title, "body": text, "labels": labels, "milestone": num})
            if i is None:
                fail(created)
            created.append(("issue", i["number"], it_title))
            print(num, i["number"], it_title)
