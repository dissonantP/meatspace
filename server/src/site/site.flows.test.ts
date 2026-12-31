import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Space } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { makeTestAuth, sessionCookie } from "../auth/testing";
import { Chain } from "../chain/chain";
import type { Links } from "../linked/links";
import { MachineLevels } from "../machines/levels";
import { SpaceAgents } from "../spaces/agent";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { SpaceUpdates } from "../spaces/updates";
import { FakeTerminalBackend } from "../terminals/testing/fake";

// A site's handler messaging its space's agent, through the whole app with the fake ACP agent.

const auth = await makeTestAuth();
const cookie = await sessionCookie(auth.secret, Date.now() + 600_000);
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** The whole app, with one link that gives full access. */
async function makeApp() {
  const kit = makeTestAgents();
  stops.push(() => kit.agents.close());
  const store = new SpaceStore(kit.dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: "/tmp/meatspace-test-attachments",
    root: () => join(kit.dir, "spaces"),
    resolveFolder: (path, host) => kit.agents.resolveFolder(path, host),
    checkHost: (host) => kit.agents.checkHost(host),
    remote: (host) => kit.agents.remoteFolders(host),
  });
  const levels = new MachineLevels(() => ({}));
  // The one link there is, which gives full access.
  levels.links = { level: () => "full", named: () => "the laptop", of: () => undefined } as unknown as Links;
  const chain = new Chain({
    spaces: store,
    agents: kit.agents,
    inbox: kit.inbox,
    record: kit.activity.record,
    levels,
  });
  stops.push(chain.start());
  const spaceAgents = new SpaceAgents({
    spaces: store,
    agents: kit.agents,
    chain,
    updates: new SpaceUpdates(kit.dir, store, kit.agents),
    folderOf: (id) => folders.agentFolder(id),
    attachmentsDir: (id) => folders.attachmentsDir(id),
  });
  const app = createApp({
    auth,
    ...kit,
    chain,
    spaces: { store, folders },
    spaceAgents,
    terminals: new FakeTerminalBackend(),
  });
  const request = (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { cookie, "content-type": "application/json", ...init.headers } });

  return { app, kit, folders, spaceAgents, request };
}

test("a handler's message waits in its space's agent's queue, and the page doesn't wait for a reply", async () => {
  const { app, folders, spaceAgents, request } = await makeApp();
  const space = Space.parse(
    await (await request("/api/spaces", { method: "POST", body: JSON.stringify({ name: "Garden" }) })).json(),
  );
  expect(
    (await request(`/api/spaces/${space.id}/site`, { method: "POST", body: JSON.stringify({ folder: "site" }) }))
      .status,
  ).toBe(201);
  const handlers = join(folders.ensure(space.id), "site/handlers");
  mkdirSync(handlers);
  writeFileSync(
    join(handlers, "deploy.js"),
    `export default async ({ agent }) => { await agent.send("Deploy the preview"); };`,
  );

  // The agent is busy with a turn that waits until it's cancelled.
  await request(`/api/spaces/${space.id}/agent/prompt`, { method: "POST", body: JSON.stringify({ text: "wait" }) });
  await vi.waitFor(() => expect(spaceAgents.of(space.id)?.state).toBe("running"), { timeout: 10_000 });
  expect((await request(`/site/${space.id}/handlers/deploy`, { method: "POST" })).status).toBe(204);
  expect(spaceAgents.queueOf(space.id)).toMatchObject([{ kind: "user", text: "Deploy the preview" }]);

  // The permalink is behind the login.
  expect((await app.request(`/site/${space.id}/`)).status).toBe(401);
});

test("over a link, what a handler says is what the link's user says there", async () => {
  const { spaceAgents, request } = await makeApp();
  const space = Space.parse(
    await (await request("/api/spaces", { method: "POST", body: JSON.stringify({ name: "Garden" }) })).json(),
  );
  const entry = await spaceAgents.promptFromLinkedSite(space.id, "Deploy it from the laptop", "~link.l1.user");
  expect(entry).toMatchObject({ kind: "user", fromHost: "~link.l1.user", origin: { by: "user", at: "~link.l1.user" } });
});
