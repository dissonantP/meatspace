import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FolderListing } from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test } from "vitest";
import { ActivityLog } from "../activity/log";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { InboxStore } from "../chain/inbox";
import { RoleStore } from "../roles/store";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { remoteHost } from "./hosts";
import { AgentManager } from "./manager";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);
const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "meatspace-folders-")));

/**
 * The local host has two roots, `work` and `spaces`, next to `outside`. `box` is "remote": its
 * prefix is `sh -c`, which, like ssh, takes the command as one command line. `bare` has no prefix,
 * and `down`'s prefix fails as an unreachable ssh does.
 */
function makeServer() {
  const top = tmp();
  const dirs = { work: join(top, "work"), spaces: join(top, "spaces"), outside: join(top, "outside") };
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const config = tmp();
  const host = (prefix?: string[]) =>
    remoteHost({ level: "chat-only", command: ["true"], roots: [dirs.work], ...(prefix ? { prefix } : {}) });
  const agents = new AgentManager({
    registry: new Registry(config),
    roles: new RoleStore(join(config, "claude", "agents"), config),
    roots: [dirs.work, dirs.spaces],
    command: fakeAgentCommand(config),
    hosts: {
      box: host(["sh", "-c"]),
      bare: host(),
      down: host(["sh", "-c", 'echo "ssh: connect to host down: No route to host" >&2; exit 255', "-"]),
    },
    record: new ActivityLog(config).record,
  });
  running.push(agents);
  const app = createApp({
    auth,
    agents,
    roles: new RoleStore(join(config, "claude", "agents"), config),
    inbox: new InboxStore(config),
    activity: new ActivityLog(config),
    terminals: new FakeTerminalBackend(),
  });
  const list = async (host: string, path?: string) => {
    const query = path === undefined ? "" : `?${new URLSearchParams({ path })}`;
    const res = await app.request(`/api/agents/hosts/${host}/folders${query}`, { headers: { cookie } });
    return { status: res.status, body: (await res.json()) as { folders: string[]; error?: string } };
  };
  return { dirs, list };
}

test("the folder browser starts at the host's roots and lists a folder's subfolders, real paths in name order", async () => {
  const { dirs, list } = makeServer();
  expect(await list("local")).toEqual({ status: 200, body: { folders: [dirs.work, dirs.spaces] } });

  for (const name of ["zeta", "Alpha", "beta", ".git", "it's $(touch pwned) a\nname"]) mkdirSync(join(dirs.work, name));
  writeFileSync(join(dirs.work, "file.md"), "");
  // A symlink is left out, even to a folder inside the roots.
  symlinkSync(join(dirs.work, "beta"), join(dirs.work, "link"));
  const { status, body } = await list("local", dirs.work);
  expect(status).toBe(200);
  expect(FolderListing.parse(body)).toEqual({
    root: dirs.work,
    path: dirs.work,
    folders: ["Alpha", "beta", "it's $(touch pwned) a\nname", "zeta"].map((n) => join(dirs.work, n)),
  });
  expect((await list("local", join(dirs.work, "it's $(touch pwned) a\nname"))).body.folders).toEqual([]);

  // A path through `..` or a symlink to a folder inside the roots is listed as its real path.
  const via = await list("local", `${dirs.work}/zeta/../link`);
  expect(via.body).toEqual({ root: dirs.work, path: join(dirs.work, "beta"), folders: [] });
  expect((await list("local", `${dirs.spaces}/`)).body).toMatchObject({ root: dirs.spaces, path: dirs.spaces });
});

test("the folder browser refuses folders outside the host's roots, including through `..` and symlinks", async () => {
  const { dirs, list } = makeServer();
  mkdirSync(join(dirs.outside, "secret"));
  symlinkSync(dirs.outside, join(dirs.work, "escape"));
  writeFileSync(join(dirs.work, "file"), "");
  mkdirSync(`${dirs.work}\n`);
  for (const path of [
    dirs.outside,
    `${dirs.work}/..`,
    `${dirs.work}/../outside`,
    `${dirs.work}/escape/..`,
    // Only a folder named the root plus a newline, outside it, could match a path that loses it.
    `${dirs.work}\n`,
    join(dirs.work, "escape"),
    join(dirs.work, "escape", "secret"),
    `${dirs.work}shop`,
    "/",
    join(dirs.work, "missing"),
    join(dirs.work, "file"),
  ]) {
    const { status, body } = await list("local", path);
    expect({ path, status, body }).toEqual({
      path,
      status: 400,
      body: { error: "no such folder in the allowed folders" },
    });
  }
});

test("on another host the folder browser runs through its command prefix, with that host's roots", async () => {
  const { dirs, list } = makeServer();
  mkdirSync(join(dirs.work, "it's"));
  mkdirSync(join(dirs.spaces, "local only"));
  expect((await list("box")).body).toEqual({ folders: [dirs.work] });
  expect((await list("box", dirs.work)).body).toEqual({
    root: dirs.work,
    path: dirs.work,
    folders: [join(dirs.work, "it's")],
  });
  // `spaces` is a root here, not on box.
  expect((await list("box", dirs.spaces)).status).toBe(400);
  expect(await list("box", `${dirs.work}/..`).then((r) => r.status)).toBe(400);

  expect((await list("bare", dirs.work)).body.error).toMatch(/no command prefix/);
  expect(await list("down", dirs.work)).toEqual({
    status: 502,
    body: { error: "ssh: connect to host down: No route to host" },
  });
  expect((await list("nope", dirs.work)).status).toBe(404);
  // A path is absolute: a relative one would depend on where the host's shell starts.
  expect(await list("local", "work")).toEqual({
    status: 400,
    body: { error: "not an absolute path: work" },
  });
});
