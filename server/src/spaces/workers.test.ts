import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentSession, Space, SpaceNode } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";

// Agents starting workers as child spaces, through the meatspace tools called by the fake ACP agent.

afterEach(stopServers);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** A server with a "Repo" space on a git repo, whose agent is started and idle, in `mode`. */
async function repoSpace(mode = "plan") {
  const s = makeServer();
  const repo = join(s.dirs.projects, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "README.md"), "hi\n");
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "first");
  const res = await s.call("/spaces", {
    method: "POST",
    body: { name: "Repo", settings: { folder: { kind: "existing", path: repo }, permissionMode: mode } },
  });
  const space = Space.parse(await res.json());
  expect((await s.call(`/spaces/${space.id}/agent/prompt`, { method: "POST", body: { text: "hi" } })).status).toBe(202);
  const agent = await until(() => s.spaceAgents.of(space.id), "the space's agent");
  await s.idle(agent.id);
  s.roles.create({ id: "builder", name: "Builder", description: "", prompt: "Build." });
  return { s, repo, space, agent: agent.id };
}

/** The worker's brief, once it's in its inbox. */
const briefOf = (s: ReturnType<typeof makeServer>, sessionId: string) =>
  until(async () => (await s.inboxOf(sessionId)).find((e) => e.kind === "brief"), "the worker's brief");

test("an agent starts a worker with a new worktree: a child space with its own agent, briefed", async () => {
  const { s, repo, space, agent } = await repoSpace();
  const started = await s.result(agent, "start_worker", {
    name: "Login fix",
    role: "builder",
    brief: "fix the login",
    folder: { kind: "new-worktree", repo },
  });

  const worker = s.spaces.get(started.spaceId);
  expect(worker).toMatchObject({ name: "Login fix", parentId: space.id, settings: { role: "builder" } });
  expect(s.spaces.tree().children[0]?.children.map((c) => c.id)).toEqual([worker.id]);
  expect(started.folder).toMatchObject({ kind: "new-worktree", repo, branch: "login-fix" });
  expect(git(started.folder.path, "branch", "--show-current")).toBe("login-fix");

  const session = s.agents.get(started.sessionId);
  expect(session).toMatchObject({ spaceId: worker.id, cwd: started.folder.path, role: { id: "builder" } });
  expect(s.spaceAgents.of(worker.id)?.id).toBe(started.sessionId);
  // In the caller's mode, not the role's or the default.
  expect(session?.modes?.currentModeId).toBe("plan");
  expect(await briefOf(s, started.sessionId)).toMatchObject({ from: agent, text: "fix the login" });
}, 30_000);

test("an agent starts a worker in its own folder, with the default role", async () => {
  const { s, repo, space, agent } = await repoSpace();
  expect((await s.call("/roles/builder/default", { method: "PUT" })).status).toBeLessThan(300);
  const started = await s.result(agent, "start_worker", {
    name: "Reviewer",
    brief: "look it over",
    folder: { kind: "existing", path: repo },
  });
  expect(s.spaces.get(started.spaceId)).toMatchObject({
    parentId: space.id,
    settings: { folder: { kind: "existing", path: repo }, role: "builder" },
  });
  expect(s.agents.get(started.sessionId)).toMatchObject({
    cwd: repo,
    spaceId: started.spaceId,
    role: { id: "builder" },
  });
  expect(await briefOf(s, started.sessionId)).toMatchObject({ from: agent, text: "look it over" });
}, 30_000);

test("a worker is refused for an agent that isn't a space's, or for a role there's no such one of", async () => {
  const { s, repo, agent } = await repoSpace();
  const before = s.spaces.tree();
  const unknownRole = await s.tool(agent, "start_worker", {
    name: "W",
    role: "nobody",
    brief: "x",
    folder: { kind: "new-worktree", repo },
  });
  expect(unknownRole.result.isError).toBe(true);
  expect(unknownRole.result.content[0].text).toContain("no role nobody");

  const res = await s.call("/agents/sessions", { method: "POST", body: { cwd: s.dirs.projects } });
  const loose = AgentSession.parse(await res.json());
  await s.idle(loose.id);
  const notSpace = await s.tool(loose.id, "start_worker", {
    name: "W",
    brief: "x",
    folder: { kind: "existing", path: repo },
  });
  expect(notSpace.result.isError).toBe(true);
  expect(notSpace.result.content[0].text).toContain("you aren't a space's agent");

  const outside = await s.tool(agent, "start_worker", {
    name: "W",
    brief: "x",
    folder: { kind: "existing", path: "/etc" },
  });
  expect(outside.result.isError).toBe(true);
  expect(s.spaces.tree()).toEqual(before);
  expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
}, 30_000);

test("workers show in the space tree over the API, nest, and are still there with their agents after a restart", async () => {
  const { s, repo, space, agent } = await repoSpace();
  const first = await s.result(agent, "start_worker", {
    name: "Login fix",
    brief: "one",
    folder: { kind: "new-worktree", repo },
  });
  // A name that makes the same branch gets its own worktree and branch.
  const second = await s.result(agent, "start_worker", {
    name: "login fix",
    brief: "two",
    folder: { kind: "new-worktree", repo },
  });
  expect(second.folder.path).not.toBe(first.folder.path);
  expect(second.folder.branch).not.toBe(first.folder.branch);
  await s.idle(first.sessionId);
  // A worker starts its own worker, under its own space.
  const nested = await s.result(first.sessionId, "start_worker", {
    name: "Sub",
    brief: "three",
    folder: { kind: "existing", path: first.folder.path },
  });

  const shape = async (server: ReturnType<typeof makeServer>) => {
    const tree = SpaceNode.parse(await (await server.call("/spaces")).json());
    const repoNode = tree.children.find((n) => n.id === space.id);
    return repoNode?.children.map((n) => [n.id, n.children.map((c) => c.id)]);
  };
  const expected = [
    [first.spaceId, [nested.spaceId]],
    [second.spaceId, []],
  ];
  expect(await shape(s)).toEqual(expected);

  await s.idle(agent);
  await s.idle(nested.sessionId);
  const dirs = s.dirs;
  await stopServers();
  const restarted = makeServer(dirs);
  expect(await shape(restarted)).toEqual(expected);
  const agentAfter = AgentSession.parse(await (await restarted.call(`/spaces/${first.spaceId}/agent`)).json());
  expect(agentAfter.id).toBe(first.sessionId);
}, 60_000);

test("a worker runs in the caller's current mode, after the caller's mode was switched", async () => {
  const { s, repo, agent } = await repoSpace("plan");
  const res = await s.call(`/agents/sessions/${agent}/mode`, { method: "PUT", body: { modeId: "acceptEdits" } });
  expect(res.status).toBeLessThan(300);
  const started = await s.result(agent, "start_worker", {
    name: "W",
    brief: "x",
    folder: { kind: "existing", path: repo },
  });
  expect(s.agents.get(started.sessionId)?.modes?.currentModeId).toBe("acceptEdits");
  expect(s.spaces.get(started.spaceId).settings.permissionMode).toBe("acceptEdits");
}, 30_000);

test("bad worker requests are refused and make nothing", async () => {
  const { s, agent } = await repoSpace();
  const plain = join(s.dirs.projects, "plain");
  mkdirSync(plain);
  const before = s.spaces.tree();
  for (const args of [
    { name: "", brief: "x", folder: { kind: "auto" } },
    { name: "W", brief: "", folder: { kind: "auto" } },
    { name: "W", brief: "x" },
    { name: "W", brief: "x", folder: { kind: "new-worktree", repo: plain } },
    { name: "W", brief: "x", folder: { kind: "new-worktree", repo: "/etc" } },
  ]) {
    const out = await s.tool(agent, "start_worker", args);
    expect(out.result.isError, JSON.stringify(args)).toBe(true);
  }
  expect(s.spaces.tree()).toEqual(before);
}, 30_000);
