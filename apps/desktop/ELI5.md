<!-- eli5:generated commit=a0f128c -->
# apps/desktop

The desktop app: the same web app in a native window (Tauri), with the simulation sidecar
built in, so the engine can run outside the page with nothing installed but the app.

## Where it fits

- Up one level: [project overview](../../ELI5.md).
- Shows the built [web app](../web/ELI5.md) (`apps/web/dist`), unchanged. Nothing is loaded
  from the network.
- Bundles `tools/sidecar`, compiled by Bun into one executable, which hosts the
  [runner](../../packages/runner/ELI5.md) the page would otherwise run in its Web Worker.
- Built by `pnpm desktop:build` (needs Rust, Bun and the Tauri prerequisites) and by the
  Desktop workflow in CI. `pnpm verify` only type-checks and tests its TypeScript.

## What's inside

- `src/build-sidecar.ts`: runs `bun build --compile` on the sidecar for this machine and puts
  the result where Tauri looks for it: `src-tauri/binaries/manufact-sim-<target triple>`.
  `names.ts` works out those names from `rustc -vV` (tested in `names.test.ts`).
- `src-tauri/src/main.rs`: the app. On start it runs the sidecar with `--port 0
  --exit-with-stdin`, waits up to 15 s for the line saying where it listens, and passes that
  address to the page before it loads, as `window.__MANUFACT__.sidecar`. Then it opens the
  window. When the app exits it kills the sidecar; if the app dies, the sidecar sees its stdin
  close and exits by itself.
- `src-tauri/tauri.conf.json`: the window's source, the content security policy, the bundled
  sidecar (`externalBin`), icons and installer settings. `capabilities/default.json` grants
  the page nothing: it can't call native APIs.
- `src-tauri/scripts/smoke.js`: smoke mode (see Bridges).
- `icon.svg`: the source of `src-tauri/icons`, which `tauri icon` generated once.

## Bridges

**App → page:** an initialization script sets `window.__MANUFACT__ = {sidecar}` before any of
the page's code runs. The page checks the address like a `?sim=` one and, if it's fine, shows
the engine choice in Settings. It still starts with its Web Worker; choosing the sidecar
reloads it with `?sim=` set.

**Page → sidecar:** an ordinary local WebSocket. The policy allows only `ws://127.0.0.1:*`
beyond the app's own files, and the sidecar accepts the app's `tauri://localhost` or
`http://tauri.localhost` origin.

**Smoke mode:** with `MANUFACT_SMOKE=worker` or `sidecar`, the app also injects `smoke.js` and
registers one native command, `smoke_report`. The script points the page at that engine, waits
until the clock passes 30 sim-seconds with robots on the floor, and reports; the app exits 0,
or 1 on an error or after 60 s. CI runs both on Linux under `xvfb-run`.

## Gotchas

- If the sidecar doesn't start, the app opens anyway with the Web Worker only, and the engine
  choice doesn't appear.
- The installers aren't signed, so macOS and Windows warn before opening them.
- The compiled sidecar is about 100 MB, since it carries the Bun runtime.
- Linux's webview (WebKitGTK) ignores colours on native controls, so the web app draws its own
  selects.
