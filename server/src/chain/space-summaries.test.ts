import { SpaceSummary } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, summarized } from "./testing/server";

// A space's Summary tab: what happened in it and its subspaces since the user's bookmark there,
// end to end with the fake ACP agent and the fake summarizer (which answers with the log's last line).

afterEach(stopServers);

type Server = ReturnType<typeof makeServer>;
const read = async (s: Server, id: string, query = "") => {
  const res = await s.call(`/spaces/${id}/summary${query}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return SpaceSummary.parse(await res.json());
};
const seen = (s: Server, id: string, cursor: SpaceSummary["cursor"]) =>
  s.call(`/spaces/${id}/summary/seen`, { method: "POST", body: { cursor } });
const summaryPrompts = () => summarized.filter((p) => p.startsWith("You brief the person"));
const summaryCalls = () => summaryPrompts().length;
/** The prompt of the summary written last (a description is written after it). */
const lastPrompt = () => summaryPrompts().at(-1) ?? "";

test("work in a child space is in the parent's summary; once seen, nothing new without an AI call", async () => {
  const s = makeServer();
  const { top, worker } = await s.spaceTeam();
  const outsider = await s.startSpace(await s.createSpace("Other"));
  await s.ask(worker, "fix the tests");

  const first = await read(s, top.id);
  expect(first.since).toBeNull();
  expect(first.summary?.text).toMatch(/Team \/ Task, agent .*: turn ended: end_turn$/);
  const prompt = lastPrompt();
  expect(prompt).toContain("You brief the person who owns these spaces, on what changed in space Team since the start");
  expect(prompt).toContain("prompted: fix the tests");
  expect(prompt).not.toContain("A list of facts");
  expect(prompt).not.toContain(outsider);

  // Read again with nothing new: the same summary, not written again.
  const calls = summaryCalls();
  expect((await read(s, top.id)).summary).toEqual(first.summary);
  expect(summaryCalls()).toBe(calls);

  expect((await seen(s, top.id, first.cursor)).status).toBe(204);
  const after = await read(s, top.id);
  expect(after).toMatchObject({ since: first.cursor.at });
  expect(after.summary).toBeUndefined();
  // The summary you saw stays, as the last one.
  expect(after.last).toEqual(first.summary);
  expect(summaryCalls()).toBe(calls);

  // Only what's new since the bookmark, and the space's own agent counts too.
  const lead = s.spaceAgents.of(top.id)?.id as string;
  await s.ask(lead, "plan the release");
  // Not waited for, a summary being written shows the last one seen, as updating; once written, it's returned.
  const quick = await read(s, top.id, "?wait=false");
  expect(quick).toMatchObject({ updating: true, last: first.summary });
  expect(quick.summary).toBeUndefined();
  const next = await read(s, top.id);
  expect((await read(s, top.id, "?wait=false")).summary).toEqual(next.summary);
  expect(next.summary?.since).toBe(first.cursor.at);
  expect(lastPrompt()).toContain("since you last looked");
  expect(lastPrompt()).toContain(": plan the release");
  expect(lastPrompt()).not.toContain("fix the tests");
}, 30_000);

test("the bookmark is per space, outlives a restart, and an older read doesn't move it back", async () => {
  const s = makeServer();
  const { top, task, worker } = await s.spaceTeam();
  await s.ask(worker, "work");
  const old = await read(s, top.id);
  await s.ask(worker, "more work");
  const newer = await read(s, top.id);
  expect((await seen(s, top.id, newer.cursor)).status).toBe(204);
  expect((await seen(s, top.id, old.cursor)).status).toBe(204);
  // Task's own bookmark hasn't moved.
  expect((await read(s, task.id)).summary).toBeDefined();
  await stopServers();

  const again = makeServer(s.dirs);
  const kept = await read(again, top.id);
  expect(kept).toMatchObject({ since: newer.cursor.at, last: newer.summary });
  expect(kept.summary).toBeUndefined();
}, 30_000);

test("a failed summary says why, doesn't move anything, and is tried again on the next read", async () => {
  const s = makeServer();
  const { top, worker } = await s.spaceTeam();
  await s.ask(worker, "FAIL_SUMMARY");
  const failed = await read(s, top.id);
  expect(failed).toMatchObject({ error: "the summarizer failed" });
  expect(failed.summary).toBeUndefined();
  const calls = summaryCalls();
  await read(s, top.id);
  expect(summaryCalls()).toBe(calls + 1);
}, 30_000);

test("unknown spaces, bad ids and cursors ahead of the log are refused", async () => {
  const s = makeServer();
  const top = await s.createSpace("Team");
  expect((await s.call("/spaces/sp_nope/summary")).status).toBe(404);
  expect((await s.call("/spaces/..%2F/summary")).status).toBe(400);
  const { cursor } = await read(s, top.id);
  expect((await seen(s, top.id, { ...cursor, pos: cursor.pos + 100 })).status).toBe(400);
  expect((await seen(s, top.id, { pos: 0 } as never)).status).toBe(400);
  expect((await seen(s, "sp_nope", cursor)).status).toBe(404);
});
