import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { siteRunner } from "../../site/runner";
import { localFiles } from "../../spaces/space-files";
import { ASK_PROFILE, codexHome } from "../cli/codex-home";
import { Holder } from "./holder";
import { SOCKET } from "./places";
import { serveHolder } from "./serve";

/** A holder's folder, beside a space's: where the socket is that a sandboxed command mustn't reach. */
async function served() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-sandbox-")));
  const [holder, space] = [join(dir, "holder"), join(dir, "space")];
  mkdirSync(holder, { mode: 0o700 });
  mkdirSync(space);
  const server = await serveHolder(new Holder(() => Promise.reject(new Error("no agents here")) as never), holder);
  onTestFinished(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, space, socket: join(holder, SOCKET) };
}

const [CONNECTED, REFUSED] = [10, 11];
/** Tells by its exit code, as a sandboxed Node can't write to a pipe of Node's (a socket). */
const PROBE = `require("node:net").connect(process.argv[1])
  .on("connect", () => process.exit(${CONNECTED})).on("error", () => process.exit(${REFUSED}));`;

// Not tried on a Mac, whose sandbox is another.
test.runIf(process.platform === "linux")(
  "a command in Codex's sandbox can't reach the agents",
  async () => {
    const { dir, space, socket } = await served();
    const env = { PATH: process.env.PATH, HOME: dir };
    const home = codexHome({ dir: join(dir, "codex"), claudeDir: join(dir, "claude"), attachments: join(dir, "a") }, {
      ...env,
      CODEX_HOME: join(dir, "theirs"),
    } as NodeJS.ProcessEnv);
    // The Ask mode doesn't let a command see this Node, which the probe is run with.
    const config = join(home, "config.toml");
    const reads = `[permissions.${ASK_PROFILE}.filesystem]\n`;
    expect(readFileSync(config, "utf8")).toContain(reads);
    const withNode = `${reads}${JSON.stringify(dirname(process.execPath))} = "read"\n`;
    writeFileSync(config, readFileSync(config, "utf8").replace(reads, withNode));
    const codex = join(
      dirname(createRequire(import.meta.url).resolve("@openai/codex/package.json")),
      "bin",
      "codex.js",
    );
    const reach = (mode: string) => {
      const args = [codex, "sandbox", "-P", mode, "--", process.execPath, "-e", PROBE, socket];
      const child = spawn(process.execPath, args, { cwd: space, env: { ...env, CODEX_HOME: home }, stdio: "ignore" });
      return new Promise((resolve) => child.on("exit", resolve));
    };
    for (const mode of [ASK_PROFILE, ":read-only", ":workspace"])
      expect([mode, await reach(mode)]).toEqual([mode, REFUSED]);
    // The probe does get through where nothing holds it.
    expect(await reach(":danger-full-access")).toBe(CONNECTED);
  },
  60_000,
);

test("a Site's handler can't reach the agents", async () => {
  const { space, socket } = await served();
  mkdirSync(join(space, "site/handlers"), { recursive: true });
  writeFileSync(
    join(space, "site/handlers/probe.js"),
    `import { connect } from "node:net";
    export default () => new Promise((resolve) => {
      const say = (text) => resolve(new Response(text));
      try {
        connect(${JSON.stringify(socket)}).on("connect", () => say("connected")).on("error", (e) => say("refused: " + e.code));
      } catch (e) { say("refused: " + e.code); }
    });`,
  );
  const res = await siteRunner(localFiles(space), space, "site").handler(
    "probe",
    new Request("http://m/x"),
    async () => {},
  );
  expect(await res.text()).toMatch(/^refused/);
});
