# Contributing to Manufact

Thanks for helping. People and coding agents follow the same process.

## Getting set up

1. Install Node 22 (`nvm use` reads `.nvmrc`) and enable pnpm with `corepack enable`.
2. Run `pnpm install`. This also points git at `.githooks/`, so the pre-commit hook runs Biome
   and the type checker before each commit.
3. Run `pnpm dev` to open the web app, or `pnpm test` to run the tests.

[AGENTS.md](AGENTS.md) lists every command, the repo layout and the rules for the
simulation core; [docs/architecture.md](docs/architecture.md) explains how the pieces fit.

## Making a change

1. Pick or open an issue. Work is grouped into milestones (see [docs/roadmap.md](docs/roadmap.md)).
2. Branch from `main`, keep the change focused on that issue, and add or update tests.
3. Run `pnpm verify` (type check, lint, tests, build and the agent-readiness grade).
4. Open a pull request using the template and reference the issue (`Closes #N`).

## Ground rules

- `packages/sim-core` must stay deterministic: no wall-clock time, `Math.random` or platform
  APIs. See the rules in AGENTS.md.
- Don't weaken or skip a test to make CI pass.
- Don't commit build output, dependencies or secrets.
