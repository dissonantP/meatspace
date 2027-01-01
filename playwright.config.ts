import { mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { cleanEnv } from "./scripts/clean-env";
import { fakeSpeech } from "./server/src/speech/testing";
import { defaultHcSocket } from "./server/src/terminals/herdr-core/client";
import { hasHc } from "./server/src/terminals/testing/core";
import { makeRoot } from "./vitest.tmp";

cleanEnv();
// The run's temp root (vitest.tmp.ts), made once: workers load this file again and inherit it.
process.env.MEATSPACE_E2E_TMP ??= makeRoot();
process.env.TMPDIR = process.env.MEATSPACE_E2E_TMP;
// A home of the run's own, for the server and the tests: attachments, logins and the rest of what's
// kept under ~ never touch the user's. The browsers stay where they're installed.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(homedir(), ".cache", "ms-playwright");
process.env.HOME = join(process.env.MEATSPACE_E2E_TMP, "home");
// With a folder in it, for the folder browser (e2e/admin-allowed-folders.e2e.ts).
mkdirSync(join(process.env.HOME, "code", "example"), { recursive: true });
// Runs against MEATSPACE_E2E_URL if set (its password in MEATSPACE_E2E_PASSWORD), otherwise against
// the built server (`npm run build` first), started on its own port with a fresh config folder.
const external = process.env.MEATSPACE_E2E_URL;
// MEATSPACE_E2E_PORT lets builders in parallel worktrees each run their own server.
const port = Number(process.env.MEATSPACE_E2E_PORT ?? 8197);
const config = join(tmpdir(), `meatspace-e2e-${port}`);
// The local host's projects root; e2e/folder-browser.e2e.ts fills it with fixture folders.
export const projectsFixture = join(tmpdir(), `meatspace-e2e-fixture-${port}`, "projects");
// The run's temp root starts empty, and tests make folders inside this one.
mkdirSync(projectsFixture, { recursive: true });
const PROJECTS = ["phone", "tablet", "laptop", "wide"];
/**
 * A herdr-core of the run's own, so its terminals never land in the user's live one; e2e/teardown.ts
 * stops it. HC_SOCKET is cleared, since one set for the shell running the tests names the live core.
 * Without `hc` (GitHub Actions) there is none, and the terminal tests skip.
 */
export const hcEnv = {
  HC_SOCKET: "",
  HC_SESSION: `meatspace-e2e-${port}`,
  XDG_STATE_HOME: join(tmpdir(), `meatspace-e2e-hc-${port}`),
};
export const withHc = hasHc();
const hcSocket = defaultHcSocket({ ...process.env, ...hcEnv }, process.getuid?.() ?? 0);
/**
 * Hosts that can go down: a host's agent process fails to start, as if it were offline, until the file
 * hostUp(host) exists. Each project and test file has its own, so they don't share its state.
 */
export const hostUp = (host: string) => join(config, `host-up-${host}`);
/** The project's host for e2e/crash-restart.e2e.ts, whose agent it leaves running. */
export const restartHost = (project: string) => `restart-${project}`;
/** A host that's always up, running the scripted agent (server/src/agents/testing/fake-agent.ts). */
export const FAKE_HOST = "fake";
/**
 * The folder for spaces on the fake hosts: one of their own, never all of tmpdir(), which every
 * docs index would then walk.
 */
export const FAKE_FOLDER = join(tmpdir(), `meatspace-e2e-spaces-${port}`);
mkdirSync(FAKE_FOLDER, { recursive: true });
/** Speech recognition that "hears" what a test writes to said.txt there (e2e/conversation.e2e.ts). */
export const SPEECH = fakeSpeech(join(tmpdir(), `meatspace-e2e-speech-${port}`));
/** A fake host of the project's own, for an agent to crash on (e2e/whats-new.e2e.ts). */
export const crashHost = (project: string) => `crash-${project}`;
const fakeAgent = `mkdir -p ${config}/fake-agent && exec ${import.meta.dirname}/node_modules/.bin/tsx ${import.meta.dirname}/server/src/agents/testing/fake-agent.ts ${config}/fake-agent`;
const flagged = (host: string) => [
  host,
  { command: ["sh", "-c", `test -e ${hostUp(host)} || exit 255; ${fakeAgent}`], roots: [tmpdir()] },
];
// Its files are this machine's, so `env` runs its other commands (saving attachments, the folder browser).
const testHosts = {
  [FAKE_HOST]: { command: ["sh", "-c", fakeAgent], prefix: ["env"], roots: [tmpdir()] },
  ...Object.fromEntries(
    PROJECTS.flatMap((p) => [
      flagged(restartHost(p)),
      // For agents told to crash, which takes the host's process down with them.
      [crashHost(p), { command: ["sh", "-c", fakeAgent], roots: [tmpdir()] }],
    ]),
  ),
};
/**
 * The summarizer, without an AI call, as a shell command: the summary of a log is the log, after its
 * "Log:" (or "Log, oldest first:") line; a space's summary combined from several is them, after its
 * "Space:" line; a space's description is the summary it's written from, after its "Newest summary" line.
 * Asked for a color scheme, it answers with the colors it was given and a pink accent, and, asked for something
 * "unreadable", with the text in the background's color.
 */
export const FAKE_SUMMARY =
  "awk 'NR == 1 { s = /^You pick the colors/; c = /^You combine/ } s && /^The user asks:.*unreadable/ { u = 1 } " +
  's && /^[{]/ { gsub(/"accent":"#[0-9a-f]+"/, "\\"accent\\":\\"#ff00aa\\""); ' +
  'if (u) gsub(/"fg":"#[0-9a-f]+"/, "\\"fg\\":\\"#0a0a0a\\""); print } s { next } ' +
  "on { print; next } c ? /^Space: / : /^(Log[:,]|Newest summary)/ { on = 1 }'";
const fakeSummarizer = ["sh", "-c", FAKE_SUMMARY];
/** The plan's usage, without the Claude CLI: both limits, as e2e/status-bar.e2e.ts expects. */
export const FAKE_LIMITS = {
  five_hour: { utilization: 42, resets_at: "2030-01-01T15:20:00Z" },
  seven_day: { utilization: 7, resets_at: "2030-01-06T09:00:00Z" },
};
const fakeUsage = [
  process.execPath,
  "-e",
  `process.stdin.once("data", (d) => console.log(JSON.stringify({ type: "control_response", response: { request_id: JSON.parse(d).request_id, response: { rate_limits: ${JSON.stringify(FAKE_LIMITS)} } } })))`,
];
process.env.MEATSPACE_E2E_PASSWORD ??= "e2e password";

const session = { storageState: "e2e/.auth.json" };
const width = (name: string, w: number) => ({
  name,
  dependencies: ["login"],
  use: { ...session, viewport: { width: w, height: 900 } },
});

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  // One server holds every test's pins, news and needs-you: side by side, files undo and cover each other's.
  workers: 1,
  globalTeardown: "./e2e/teardown.ts",
  use: { baseURL: external ?? `http://127.0.0.1:${port}`, screenshot: "only-on-failure" },
  projects: [
    { name: "login", testMatch: "login.setup.ts" },
    {
      name: "phone",
      dependencies: ["login"],
      use: { ...devices["iPhone 13"], ...session, browserName: "chromium", viewport: { width: 375, height: 812 } },
    },
    width("tablet", 720),
    width("laptop", 1440),
    width("wide", 2360),
  ],
  webServer: external
    ? undefined
    : {
        command: `${withHc ? `env XDG_STATE_HOME=${hcEnv.XDG_STATE_HOME} node_modules/.bin/tsx e2e/hc-stop.ts ${hcEnv.HC_SESSION} && env HC_SOCKET= HC_SESSION=${hcEnv.HC_SESSION} XDG_STATE_HOME=${hcEnv.XDG_STATE_HOME} hc server start >/dev/null && ` : ""}rm -rf ${config} && mkdir -p ${config} && printenv MEATSPACE_E2E_SETTINGS > ${config}/settings.json && printenv MEATSPACE_E2E_PASSWORD | npm run set-password && npm start`,
        // A Claude folder of its own, so roles and instructions made in tests never touch the real ~/.claude.
        env: {
          MEATSPACE_CONFIG: config,
          MEATSPACE_CLAUDE_DIR: `${config}/claude`,
          MEATSPACE_HC_SOCKET: hcSocket,
          // Terminals run sh, which takes what's typed before it's ready (fish drops it as it starts).
          SHELL: "/bin/sh",
          MEATSPACE_ADDR: `127.0.0.1:${port}`,
          MEATSPACE_PROJECTS: projectsFixture,
          MEATSPACE_SPEECH_DIR: SPEECH,
          // Offline hosts are tried again every 3 seconds.
          MEATSPACE_E2E_SETTINGS: JSON.stringify({
            checkEveryMinutes: 0.05,
            hosts: testHosts,
            summaries: { command: fakeSummarizer },
            usage: { command: fakeUsage },
          }),
        },
        url: `http://127.0.0.1:${port}/api/health`,
      },
});
