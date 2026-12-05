# manufact

An automated warehouse emulator with scenarios and error injection.

Manufact simulates a tote-based goods-to-person fulfillment center in 3D in the browser:

- It generates orders from your settings.
- Grid robots carry shelf pods to pick stations, where human or robotic pickers fill totes for packing and shipping.
- You can inspect any robot, pod, station or order.
- You can inject faults such as robot stalls, dropped pods, mispicks and mislabeled items, and watch the system recover.

Status: planning. No code has landed yet.

- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md): milestones M0–M9 and their issues. To create them on GitHub, run `python3 scripts/create_backlog.py` with an authenticated `gh` CLI.
