# manufact

An automated warehouse emulator with scenarios and error injection.

Manufact simulates a tote-based goods-to-person fulfillment center in 3D in the browser:

- It generates orders from your settings.
- Grid robots carry shelf pods to pick stations, where human or robotic pickers fill totes for packing and shipping.
- You can inspect any robot, pod, station or order.
- You can inject faults such as robot stalls, dropped pods, mispicks and mislabeled items, and watch the system recover.

Status: early development (milestone M0: foundation). The web app shows an empty warehouse floor.

## Setup

Requires Node 22 (see `.nvmrc`) and pnpm 10.

```bash
corepack enable       # provides the pnpm version pinned in package.json
pnpm install          # install dependencies and enable the pre-commit hook
pnpm dev              # start the web app at http://localhost:5173
```

## Development

```bash
pnpm test             # run all tests
pnpm typecheck        # type-check every workspace
pnpm lint             # Biome lint and format check
pnpm build            # production build of the web app
pnpm verify           # everything CI runs
```

No environment variables are needed (see `.env.example`). Contributor and agent instructions
are in [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

## Docs

- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md): milestones M0–M9. They are tracked as [GitHub milestones](https://github.com/thepolytheist/manufact/milestones) and [issues](https://github.com/thepolytheist/manufact/issues).
