import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostCheck, HostInfo } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { levelsIn, MachineLevels } from "../machines/levels";
import { RoleStore } from "../roles/store";
import { detectClis } from "./clis";
import { HostAdmin } from "./host-admin";
import { hostRoutes } from "./host-routes";
import { AgentManager } from "./manager";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

vi.setConfig({ testTimeout: 60_000 });
const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});
const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-host-admin-"));

/** A folder with fake `claude` (logged in while `<bin>/logged-in` exists) and no `codex`. */
function fakeClis() {
  const bin = tmp();
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
case "$1" in
  --version) echo "claude 2.1.0 (Claude Code)" ;;
  auth) if [ -e "${bin}/logged-in" ]; then echo '{"loggedIn": true}'; else echo '{"loggedIn": false}'; exit 1; fi ;;
esac
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  // Only this folder and the system's own, so the real CLIs aren't found.
  return { bin, prefix: ["env", `PATH=${bin}:/usr/bin:/bin`] };
}

function makeAdmin(spacesOn: (host: string) => boolean = () => false) {
  const config = tmp();
  const agents = new AgentManager({
    registry: new Registry(config),
    roles: new RoleStore(join(config, "agents"), config),
    roots: [config],
    command: fakeAgentCommand(tmp()),
    record: () => {},
  });
  running.push(agents);
  const admin = new HostAdmin(config, agents, new MachineLevels(() => levelsIn(config)), spacesOn);
  const routes = hostRoutes(admin);
  const call = async (
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
    // biome-ignore lint/suspicious/noExplicitAny: each test reads the body it expects.
  ): Promise<{ status: number; body: any }> => {
    const res = await routes.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? undefined : await res.json() };
  };
  const settings = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"));
  return { config, agents, call, settings };
}

/** A command that starts the fake agent, as a host's would start its adapter. */
const reachable = () => {
  const fake = fakeAgentCommand(tmp());
  return [fake.command, ...fake.args];
};

test("the QA flow: add a host with a command and a root; it's listed, saved, and its check shows connected or error", async () => {
  const { call, settings } = makeAdmin();
  const added = await call("/box", "PUT", { command: reachable(), roots: ["/srv/work"] });
  expect(added.status).toBe(200);
  expect(HostInfo.parse(added.body)).toEqual({
    name: "box",
    roots: ["/srv/work"],
    command: expect.any(Array),
    connected: false,
    level: "replies-only",
  });
  expect(settings().hosts.box).toEqual({
    command: expect.any(Array),
    roots: ["/srv/work"],
    level: "replies-only",
  });
  expect((await call("/")).body.map((h: HostInfo) => h.name)).toEqual(["local", "box"]);

  const check = HostCheck.parse((await call("/box/check", "POST")).body);
  expect(check).toEqual({ host: expect.objectContaining({ connected: true }), clis: [] });

  // A command that fails: its check shows why, in the command's own words, and no agent CLIs.
  await call("/far", "PUT", { command: ["sh", "-c", "echo 'no route to host' >&2; exit 255"], roots: ["/srv"] });
  const failed = HostCheck.parse((await call("/far/check", "POST")).body);
  expect(failed).toEqual({ host: expect.objectContaining({ connected: false, error: "no route to host" }), clis: [] });
});

test("editing a host keeps what else settings.json has for it; a changed command applies from the next start", async () => {
  const { config, call, settings } = makeAdmin();
  writeFileSync(
    join(config, "settings.json"),
    JSON.stringify({ hosts: { box: { command: reachable(), prefix: ["x"], roots: ["/a"], sleepAfterMinutes: 3 } } }),
  );
  // A host from the file is the agent manager's only once the server has started with it.
  await call("/box", "PUT", { command: reachable(), roots: ["/a", "/b"] });
  expect(settings().hosts.box).toEqual({
    command: expect.any(Array),
    roots: ["/a", "/b"],
    sleepAfterMinutes: 3,
  });
  // From before there were levels.
  expect(levelsIn(config).box).toBe("chat-only");
  expect(HostCheck.parse((await call("/box/check", "POST")).body).host.connected).toBe(true);

  // Its agent keeps running (its sessions aren't cut off while the command is typed).
  await call("/box", "PUT", { command: ["false"], roots: ["/a"] });
  expect((await call("/")).body[1]).toMatchObject({ name: "box", command: ["false"], connected: true });
});

test("bad host settings and this machine are refused", async () => {
  const { call } = makeAdmin();
  expect((await call("/box", "PUT", { command: [], roots: ["/a"] })).status).toBe(400);
  expect((await call("/box", "PUT", { command: ["ssh"], roots: ["rel"] })).status).toBe(400);
  expect((await call("/box", "PUT", { command: ["ssh"], roots: [] })).status).toBe(400);
  expect((await call("/box", "PUT", { command: ["ssh"], prefix: [], roots: ["/a"] })).status).toBe(400);
  expect((await call("/Bad_Name", "PUT", { command: ["ssh"], roots: ["/a"] })).status).toBe(400);
  expect((await call("/local", "PUT", { command: ["ssh"], roots: ["/a"] })).status).toBe(409);
  // Adding never replaces a host that's there.
  await call("/box", "PUT", { command: ["ssh"], roots: ["/a"] });
  const add = await call("/box", "PUT", { command: ["echo"], roots: ["/b"] }, { "if-none-match": "*" });
  expect(add.status).toBe(409);
  expect((await call("/")).body[1]).toMatchObject({ name: "box", command: ["ssh"], roots: ["/a"] });
  expect((await call("/local", "DELETE")).status).toBe(409);
  expect((await call("/nope/check", "POST")).status).toBe(404);
});

test("removing a host: refused while a space is on it, else gone from the list and settings.json", async () => {
  let inUse = true;
  const { call, settings } = makeAdmin(() => inUse);
  await call("/box", "PUT", { command: ["ssh"], roots: ["/a"] });
  expect(await call("/box", "DELETE")).toEqual({ status: 409, body: { error: "spaces are on box" } });
  inUse = false;
  expect((await call("/box", "DELETE")).status).toBe(204);
  expect(settings().hosts).toEqual({});
  expect((await call("/")).body.map((h: HostInfo) => h.name)).toEqual(["local"]);
  expect((await call("/box", "DELETE")).status).toBe(404);
});

test("a host's check finds its agent CLIs through its prefix", async () => {
  const { bin, prefix } = fakeClis();
  const { call } = makeAdmin();
  await call("/box", "PUT", { command: reachable(), prefix, roots: ["/a"] });
  expect(HostCheck.parse((await call("/box/check", "POST")).body).clis).toEqual([
    { id: "claude", status: "not-logged-in", version: "2.1.0" },
    { id: "codex", status: "not-found" },
  ]);
  writeFileSync(join(bin, "logged-in"), "");
  expect((await detectClis(prefix))[0]).toEqual({ id: "claude", status: "ready", version: "2.1.0" });
  mkdirSync(join(bin, "codex"));
  // A folder of that name isn't a CLI.
  expect((await detectClis(prefix))[1]).toEqual({ id: "codex", status: "not-found" });
});

test("a command that starts but never answers: Check ends in an error, and removing the host stops it", async () => {
  const { call } = makeAdmin();
  // Starts, but nothing on it speaks ACP (as with `ssh -T box` and no adapter).
  await call("/box", "PUT", { command: ["sleep", "1000"], roots: ["/a"] });
  const check = HostCheck.parse((await call("/box/check", "POST")).body);
  expect(check.host).toMatchObject({ connected: false, error: expect.stringMatching(/no agent answered/) });

  const pending = call("/box/check", "POST");
  // Let it start before it's removed.
  await new Promise((r) => setTimeout(r, 200));
  const started = Date.now();
  expect((await call("/box", "DELETE")).status).toBe(204);
  expect((await pending).status).toBe(404);
  expect(Date.now() - started).toBeLessThan(5_000);
});
