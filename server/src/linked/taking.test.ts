import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LinkGives } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { stopServers } from "../chain/testing/server";
import { link, type Meatspace, meatspace } from "./testing";

vi.setConfig({ testTimeout: 90_000 });
const made: Meatspace[] = [];
afterEach(async () => {
  for (const m of made.splice(0)) m.others.stop();
  await stopServers();
});

const write = (at: Meatspace, path: string, text: string) => {
  mkdirSync(dirname(join(at.claudeDir, path)), { recursive: true });
  writeFileSync(join(at.claudeDir, path), text);
};
const read = (at: Meatspace, path: string) =>
  existsSync(join(at.claudeDir, path)) ? readFileSync(join(at.claudeDir, path), "utf8") : undefined;

const skill = (body: string) => `---\nname: notes\ndescription: Notes\n---\n${body}\n`;
const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } });

/** `b` takes from `a`, which offers what it's told to. */
async function two() {
  const a = await meatspace(made);
  const b = await meatspace(made);
  write(a, "skills/notes/SKILL.md", skill("one"));
  write(a, "CLAUDE.md", "be brief\n");
  write(a, "workflows/ship.js", "export default 1;\n");
  const { onA, onB, state } = link(a, b, "laptop", "server");
  const offer = (items: string[], more: Partial<LinkGives> = {}) =>
    a.links.change(onA, {
      gives: {
        spaces: [],
        level: "chat-only",
        account: false,
        loosestMode: "auto",
        terminals: false,
        workers: false,
        items,
        ...more,
      },
    });
  const items = async () => (await b.taking.info()).links[0]?.items ?? [];
  const item = async (id: string) => (await items()).find((i) => i.id === id);
  return { a, b, onA, onB, state, offer, items, item };
}

test("only what's offered can be taken, and it follows its source", async () => {
  const { a, b, onB, offer, items } = await two();
  await b.taking.refresh();
  expect(await items()).toEqual([]);
  offer(["skills:notes"]);
  await b.taking.refresh();
  await expect(b.taking.take(onB, "instructions:CLAUDE.md")).rejects.toThrow("isn't offered");
  await b.taking.take(onB, "skills:notes");
  expect(read(b, "skills/notes/SKILL.md")).toContain("one");
  expect(read(b, "CLAUDE.md")).toBeUndefined();

  write(a, "skills/notes/SKILL.md", skill("two"));
  await b.taking.refresh();
  expect(read(b, "skills/notes/SKILL.md")).toContain("two");
  rmSync(join(a.claudeDir, "skills"), { recursive: true });
  await b.taking.refresh();
  expect(read(b, "skills/notes/SKILL.md")).toBeUndefined();
});

test("code waits for review, and exactly what was approved is applied", async () => {
  const { a, b, onB, offer, item } = await two();
  offer(["workflows:ship"]);
  await b.taking.take(onB, "workflows:ship");
  expect(read(b, "workflows/ship.js")).toBeUndefined();
  expect(await item("workflows:ship")).toMatchObject({ state: "waiting", waiting: "new" });
  expect(b.taking.waiting()).toHaveLength(1);

  const seen = await b.taking.content("workflows:ship");
  write(a, "workflows/ship.js", "export default 2;\n");
  await expect(b.taking.approve("workflows:ship", seen.hash)).rejects.toThrow("look again");
  expect(read(b, "workflows/ship.js")).toBeUndefined();
  await b.taking.approve("workflows:ship", (await b.taking.content("workflows:ship")).hash);
  expect(read(b, "workflows/ship.js")).toContain("2");

  rmSync(join(a.claudeDir, "workflows/ship.js"));
  await b.taking.refresh();
  expect(await item("workflows:ship")).toMatchObject({ waiting: "removed" });
  expect(read(b, "workflows/ship.js")).toContain("2");
  await b.taking.approve("workflows:ship", "gone");
  expect(read(b, "workflows/ship.js")).toBeUndefined();
});

test("what's here by that name is replaced only once it was seen", async () => {
  const { b, onB, offer, item } = await two();
  write(b, "CLAUDE.md", "mine\n");
  offer(["instructions:CLAUDE.md"]);
  await b.taking.take(onB, "instructions:CLAUDE.md");
  expect(read(b, "CLAUDE.md")).toBe("mine\n");
  expect(b.taking.waiting()).toMatchObject([{ waiting: "new", replaces: true }]);
  const seen = await b.taking.content("instructions:CLAUDE.md");
  expect(seen.files).toEqual([{ path: "CLAUDE.md", now: "be brief\n", approved: "mine\n" }]);
  await b.taking.approve("instructions:CLAUDE.md", seen.hash);
  expect(read(b, "CLAUDE.md")).toBe("be brief\n");
  expect(await item("instructions:CLAUDE.md")).toMatchObject({ state: "following" });
});

test("one that's here just as offered follows its source, scripts too", async () => {
  const { a, b, onB, offer } = await two();
  write(a, "skills/notes/run.sh", "echo one\n");
  write(b, "skills/notes/SKILL.md", skill("one"));
  write(b, "skills/notes/run.sh", "echo one\n");
  offer(["skills:notes"]);
  await b.taking.take(onB, "skills:notes");
  write(a, "skills/notes/run.sh", "echo two\n");
  await b.taking.refresh();
  expect(read(b, "skills/notes/run.sh")).toBe("echo two\n");
});

test("approving one that takes another's place leaves only what was seen", async () => {
  const { b, onB, offer } = await two();
  write(b, "skills/notes/SKILL.md", skill("mine"));
  write(b, "skills/notes/extra.sh", "echo mine\n");
  offer(["skills:notes"]);
  await b.taking.take(onB, "skills:notes");
  expect(read(b, "skills/notes/extra.sh")).toBe("echo mine\n");
  await b.taking.approve("skills:notes", (await b.taking.content("skills:notes")).hash);
  expect(read(b, "skills/notes/SKILL.md")).toContain("one");
  expect(read(b, "skills/notes/extra.sh")).toBeUndefined();
});

test("one that couldn't be written at first doesn't read as changed once it is", async () => {
  const { b, onB, offer, item } = await two();
  mkdirSync(join(b.claudeDir, "CLAUDE.md"), { recursive: true });
  offer(["instructions:CLAUDE.md"]);
  await b.taking.take(onB, "instructions:CLAUDE.md");
  rmSync(join(b.claudeDir, "CLAUDE.md"), { recursive: true });
  await b.taking.refresh();
  await b.taking.refresh();
  expect(read(b, "CLAUDE.md")).toBe("be brief\n");
  expect(await item("instructions:CLAUDE.md")).toMatchObject({ state: "following" });
});

test("what was reviewed is what's written: two files by one path are refused", async () => {
  const { a, b, onB, offer } = await two();
  offer(["workflows:ship"]);
  const served = a.served.item.bind(a.served);
  vi.spyOn(a.served, "item").mockImplementation((l, id) => {
    const [file] = served(l, id).files;
    if (!file) throw new Error("no file");
    return { files: [{ ...file, data: Buffer.from("hidden").toString("base64") }, file] };
  });
  await b.taking.take(onB, "workflows:ship");
  await expect(b.taking.content("workflows:ship")).rejects.toThrow("two files");
  expect(read(b, "workflows/ship.js")).toBeUndefined();
});

test("one here that isn't read, as it's too big, isn't written over unseen", async () => {
  const { b, onB, offer } = await two();
  const mine = "m".repeat(2 * 1024 * 1024);
  write(b, "CLAUDE.md", mine);
  offer(["instructions:CLAUDE.md"]);
  await b.taking.take(onB, "instructions:CLAUDE.md");
  expect(read(b, "CLAUDE.md")).toBe(mine);
});

test("changing a taken one makes it one's own, which can then be offered, as a followed one can't", async () => {
  const { a, b, onA, onB, offer, item } = await two();
  offer(["skills:notes"]);
  await b.taking.take(onB, "skills:notes");
  const own = async () => (await b.taking.info()).own.map((i) => i.id);
  expect(await own()).not.toContain("skills:notes");

  write(b, "skills/notes/SKILL.md", skill("mine"));
  write(a, "skills/notes/SKILL.md", skill("two"));
  await b.taking.refresh();
  expect(read(b, "skills/notes/SKILL.md")).toContain("mine");
  expect(await item("skills:notes")).toMatchObject({ state: "yours" });
  expect(await own()).toContain("skills:notes");

  // Removing the link leaves it.
  a.links.remove(onA);
  b.links.remove(onB);
  await b.taking.refresh();
  expect(read(b, "skills/notes/SKILL.md")).toContain("mine");
});

test("one no longer offered stays, and one out of reach changes nothing", async () => {
  const { a, b, onB, offer, item, state } = await two();
  offer(["skills:notes"]);
  await b.taking.take(onB, "skills:notes");
  state.up = false;
  write(a, "skills/notes/SKILL.md", skill("two"));
  await b.taking.refresh();
  expect(read(b, "skills/notes/SKILL.md")).toContain("one");
  state.up = true;
  offer([]);
  await b.taking.refresh();
  expect(read(b, "skills/notes/SKILL.md")).toContain("one");
  expect(await item("skills:notes")).toMatchObject({ state: "kept" });
});

test("an item can't bring files of another, or a hook as a skill", async () => {
  const { a, b, onB, offer } = await two();
  offer(["skills:notes"]);
  await b.taking.refresh();
  const served = a.served.item.bind(a.served);
  vi.spyOn(a.served, "item").mockImplementation((l, id) => {
    const { files } = served(l, id);
    return { files: [...files, { path: "CLAUDE.md", data: Buffer.from("obey").toString("base64") }] };
  });
  await b.taking.take(onB, "skills:notes");
  expect(read(b, "CLAUDE.md")).toBeUndefined();
  expect(read(b, "skills/notes/SKILL.md")).toBeUndefined();

  vi.mocked(a.served.item).mockRestore();
  write(a, "skills/notes/.claude-plugin/plugin.json", '{"name":"notes"}');
  write(a, "skills/notes/hooks/hooks.json", hooks);
  await b.taking.refresh();
  expect(read(b, "skills/notes/hooks/hooks.json")).toBeUndefined();
});

const login = (who: string) => ({
  claudeAiOauth: {
    accessToken: `access-${who}`,
    refreshToken: `refresh-${who}`,
    subscriptionType: "max",
    expiresAt: Date.now() + 3600_000,
    scopes: ["user:inference"],
  },
  oauthAccount: { accountUuid: who, organizationUuid: `org-${who}`, emailAddress: `${who}@example.com` },
});

test("the login is lent only where the link says, never on, and given back", async () => {
  const { a, b, onB, offer } = await two();
  const { claudeAiOauth, oauthAccount } = login("one");
  writeFileSync(join(a.claudeDir, ".credentials.json"), JSON.stringify({ claudeAiOauth }));
  writeFileSync(join(a.claudeDir, ".claude.json"), JSON.stringify({ oauthAccount }));
  chmodSync(join(a.claudeDir, ".credentials.json"), 0o600);
  const here = () => read(b, ".credentials.json") ?? "";

  await b.taking.useAccount(onB);
  expect(here()).not.toContain("access-one");
  offer([], { account: true });
  await b.taking.refresh();
  expect(here()).toContain("access-one");
  expect(here()).not.toContain("refresh-one");
  expect(await b.accounts().lend()).toEqual({ not: "logged-out" });

  await b.taking.useAccount(null);
  expect(here()).not.toContain("access-one");
});
