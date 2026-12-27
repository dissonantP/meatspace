import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RoleList } from "@meatspace/shared";
import { expect, test } from "vitest";
import { makeTestConfig, TEST_PASSWORD } from "../auth/testing";

// QA flows for task 083, against a real server process with its own config and Claude folder.
const main = resolve(import.meta.dirname, "../main.ts");

async function startServer(config: string, claude: string) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ["--import", "tsx", main], {
    env: {
      ...process.env,
      MEATSPACE_CONFIG: config,
      MEATSPACE_CLAUDE_DIR: claude,
      MEATSPACE_ADDR: `127.0.0.1:${port}`,
      MEATSPACE_HC_SOCKET: join(mkdtempSync(join(tmpdir(), "meatspace-hc-")), "none"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (s: string) => (out += s));
  child.stderr.setEncoding("utf8").on("data", (s: string) => (err += s));
  while (!out.includes("meatspace on")) {
    const [ok] = await Promise.race([
      once(child.stdout, "data").then(() => [true]),
      once(child, "exit").then(() => [false]),
    ]);
    if (!ok) throw new Error(`server exited: ${err}`);
  }
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ password: TEST_PASSWORD }),
  });
  expect(login.status).toBe(204);
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${base}/api/roles${path}`, {
      ...init,
      headers: { cookie, origin: base, "content-type": "application/json", ...init.headers },
    });
  const stop = async () => {
    child.kill();
    if (child.exitCode === null) await once(child, "exit");
    // A planned stop, not a killed process.
    expect(child.exitCode).toBe(0);
  };
  return { call, stop, log: () => out + err };
}

test("roles are the Claude agents: list, create, edit, default in settings, old roles moved once with clashes logged", async () => {
  const config = await makeTestConfig();
  const claude = mkdtempSync(join(tmpdir(), "meatspace-claude-"));
  const agents = join(claude, "agents");
  const old = join(config, "agents");
  mkdirSync(agents);
  mkdirSync(old);
  const claudeQa = "---\nname: qa\ndescription: Claude QA\nmodel: sonnet\ncolor: red\n---\nClaude QA prompt.\n";
  writeFileSync(join(agents, "qa.md"), claudeQa);
  writeFileSync(join(agents, "reviewer.md"), "---\nname: reviewer\ndescription: Reviews\ncolor: blue\n---\nReview.\n");
  writeFileSync(join(old, "qa.md"), "---\nname: Old QA\n---\nOld QA prompt.\n");
  writeFileSync(join(old, "builder.md"), "---\nname: Old Builder\n---\nOld builder prompt.\n");

  let server = await startServer(config, claude);
  try {
    // Startup: the old-only role moved; the clash is logged and Claude's file is untouched.
    expect(server.log()).toContain("roles moved to");
    // Logged on stderr, which can come after stdout's "meatspace on".
    await expect.poll(() => server.log()).toMatch(/role qa\.md not moved/);
    expect(readFileSync(join(agents, "qa.md"), "utf8")).toBe(claudeQa);
    expect(readdirSync(old)).toEqual(["qa.md"]);

    // List shows the Claude folder's agents.
    const list = RoleList.parse(await (await server.call("")).json());
    expect(list.map((r) => r.id)).toEqual(["builder", "qa", "reviewer"]);
    expect(list.find((r) => r.id === "qa")).toMatchObject({ description: "Claude QA" });

    // Create writes into the Claude folder.
    const created = await server.call("", {
      method: "POST",
      body: JSON.stringify({ id: "designer", name: "Designer", description: "Designs", prompt: "You design." }),
    });
    expect(created.status).toBe(201);
    expect(readFileSync(join(agents, "designer.md"), "utf8")).toContain("You design.");

    // Edit rewrites the Claude file, keeping fields Meatspace doesn't edit.
    const reviewer = await server.call("/reviewer");
    const edited = await server.call("/reviewer", {
      method: "PUT",
      headers: { "if-match": reviewer.headers.get("etag") ?? "" },
      body: JSON.stringify({ name: "reviewer", description: "Edited", prompt: "New review." }),
    });
    expect(edited.status).toBe(200);
    const reviewerFile = readFileSync(join(agents, "reviewer.md"), "utf8");
    expect(reviewerFile).toContain("New review.");
    expect(reviewerFile).toContain("color: blue");

    // The default is Meatspace's setting, not part of the Claude file.
    expect((await server.call("/missing/default", { method: "PUT" })).status).toBe(404);
    expect((await server.call("/qa/default", { method: "PUT" })).status).toBe(204);
    expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))).toMatchObject({ defaultRole: "qa" });
    expect(readFileSync(join(agents, "qa.md"), "utf8")).toBe(claudeQa);
    expect(await (await server.call("/qa")).json()).toMatchObject({ id: "qa", default: true });
  } finally {
    await server.stop();
  }

  // Restart: the default persists, the moved role isn't copied again, the clash is logged again.
  server = await startServer(config, claude);
  try {
    expect(server.log()).not.toContain("roles moved to");
    // Logged on stderr, which can come after stdout's "meatspace on".
    await expect.poll(() => server.log()).toMatch(/role qa\.md not moved/);
    expect(readFileSync(join(agents, "qa.md"), "utf8")).toBe(claudeQa);
    const list = RoleList.parse(await (await server.call("")).json());
    expect(list.filter((r) => "default" in r && r.default).map((r) => r.id)).toEqual(["qa"]);
  } finally {
    await server.stop();
  }
}, 60_000);
