# Development

## Run

Installing on a fresh machine is in [[docs/INSTALL|INSTALL]]. Needs Node 24 or newer.

```
OPENUI_TELEMETRY_DISABLED=1 npm ci
npm run build
npm start
```

`npm run build` builds the UI and bundles the server into `server/dist/main.js`, which `npm start` runs, so nothing is compiled at startup. On the first start, with no password set, the server prints a one-time setup link (`/?setup=<token>`); only that link opens first run, which sets the password, checks the agent CLIs and picks the spaces folder. It listens on `127.0.0.1:8095` (set `MEATSPACE_ADDR` as `host:port`) and keeps its state in `./config` (set `MEATSPACE_CONFIG`): settings and auth at its top, and the spaces and everything in them in `config/data`. Files from before spaces (items, and the sessions, activity logs, inboxes, subscriptions, tasks and schedules at the top) are left there and never read.

For development, `npm run dev` runs the server (restarting on changes) and the Vite dev server, which forwards `/api` to it. Without a terminal (agents, scripts), `set-password` reads the password from the first line of stdin, e.g. `echo "long enough" | MEATSPACE_CONFIG=/tmp/meatspace npm run set-password`.

## Check

```
npm run check
```

This runs Biome, the token lint, the TypeScript build check (together `npm run check:static`) and only the unit tests related to files changed since the branch left `origin/main`, committed or not (`vitest --changed`; a change to `package.json` or the Vitest config runs them all). `npm test` runs the whole unit suite. CI runs `npm run check:static` and `npm test` on every push and pull request. `npm run format` fixes formatting.

The `full suite` workflow (`.github/workflows/full.yml`), started by hand with `gh workflow run full.yml --ref <branch>`, runs the static checks, the whole unit suite and the whole Playwright suite on a clean checkout, each width (Playwright project) in a job and on a server of its own; `gh run watch` follows it. `-f e2e=<name>` runs only the matching e2e files, without the other checks.

The Meatspace client on other machines is updated by hand, so the server has to work with older ones. `server/src/client/releases/` keeps what each release takes from the server, and `release.test.ts` checks this server against all with the same `PROTOCOL`. When that test says so, or when machines should get something else that changed (a fix in the client, a newer agent CLI), run `npm run release-client` and commit what it writes: Admin then shows the update.

Browser tests (Playwright, in `e2e/`) aren't part of it, since they need a server and a browser. `npm run build`, then `npm run test:e2e` starts the built server on port 8197 (or `MEATSPACE_E2E_PORT`, so several checkouts can run at once) with a fresh config and runs the flows at phone, 720, 1440 and 2360 widths. To run them against a server that's already up, set `MEATSPACE_E2E_URL` and `MEATSPACE_E2E_PASSWORD`. Run one file with `npm run test:e2e -- e2e/components.e2e.ts`. The first time, `npx playwright install chromium` fetches the browser.
