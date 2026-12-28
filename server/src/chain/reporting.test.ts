import { ReportingPromptList, RewriteEstimate, RewriteStatus } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { commandSummarizer, SummarizerSetting } from "./summarizer";
import { makeServer, stopServers, summarized, tmp, until } from "./testing/server";

// Admin › Reporting: the summarizer's settings, the prompts, and Rewrite summaries, through the API.

afterEach(stopServers);

const promptsOf = async (s: ReturnType<typeof makeServer>) =>
  ReportingPromptList.parse(await (await s.call("/reporting/prompts")).json());
const rewriteStatus = async (s: ReturnType<typeof makeServer>) =>
  RewriteStatus.parse(await (await s.call("/reporting/rewrite")).json());
const rewriteDone = (s: ReturnType<typeof makeServer>) =>
  until(async () => {
    const status = await rewriteStatus(s);
    return status.running ? undefined : status;
  }, "the rewrite");
const setPrompt = (s: ReturnType<typeof makeServer>, id: string, text: string) =>
  s.call(`/reporting/prompts/${id}`, { method: "PUT", body: { text } });

test("the summarizer's settings are saved, and the next run uses them", async () => {
  const s = makeServer();
  expect(await (await s.call("/reporting/summarizer")).json()).toEqual({
    cli: "claude",
    model: "haiku",
    codexModel: "gpt-5.6-luna",
    timeoutSeconds: 120,
    concurrency: 2,
  });
  const change = { model: "sonnet", timeoutSeconds: 30, concurrency: 1 };
  expect(await (await s.call("/reporting/summarizer", { method: "PUT", body: change })).json()).toMatchObject(change);
  expect((await s.call("/reporting/summarizer", { method: "PUT", body: { ...change, concurrency: 0 } })).status).toBe(
    400,
  );
  const setting = new SummarizerSetting(s.dirs.config);
  const summarize = commandSummarizer(() => ({ ...setting.all(), command: ["sh", "-c", 'echo "$1 $2"', "sh"] }), tmp());
  expect(await summarize("hi")).toBe("--model sonnet");
  await setting.set({ ...change, model: "opus" });
  expect(await summarize("hi")).toBe("--model opus");
});

test("a prompt is edited and reset, and its safety line always goes with it", async () => {
  const s = makeServer();
  const [, briefing] = await promptsOf(s);
  expect(briefing).toMatchObject({ id: "briefing", edited: false });
  expect(briefing?.text).toBe(briefing?.defaultText);
  const res = await setPrompt(s, "briefing", "Brief in one line, in French.");
  expect(await res.json()).toMatchObject({ id: "briefing", text: "Brief in one line, in French.", edited: true });

  const { lead, worker } = await s.spaceTeam();
  await s.ask(worker, "hello");
  await s.ask(lead, "status?");
  const prompt = summarized.findLast((p) => p.startsWith("You brief")) ?? "";
  expect(prompt).toContain("Brief in one line, in French.");
  expect(prompt).toContain(briefing?.safety);
  expect(prompt).not.toContain(briefing?.defaultText);

  expect((await setPrompt(s, "briefing", "  ")).status).toBe(400);
  expect((await setPrompt(s, "nope", "text")).status).toBe(404);
  // Setting the default's text is a reset.
  await setPrompt(s, "briefing", briefing?.defaultText ?? "");
  expect((await promptsOf(s))[1]).toEqual(briefing);
}, 30_000);

test("a summary prompt change applies from the next update on; Rewrite summaries redoes them now", async () => {
  const s = makeServer();
  const { top, worker } = await s.spaceTeam();
  await s.ask(worker, "hello");
  const before = await s.summaries.space(top.id);
  await setPrompt(s, "summary", "NEW SUMMARY PROMPT");
  // Nothing changed under it, so the summary stays as written.
  const calls = summarized.length;
  expect(await s.summaries.space(top.id)).toBe(before);
  expect(summarized.length).toBe(calls);

  const estimate = RewriteEstimate.parse(await (await s.call("/reporting/rewrite/estimate")).json());
  expect(estimate).toMatchObject({ model: "haiku", sessions: 2 });
  expect(estimate.logLines).toBeGreaterThan(0);
  // A session summary each, and Team's combining its own agent's with Task's.
  expect(estimate.calls).toBe(3);
  expect(estimate.tokens).toBeGreaterThan(0);

  expect((await s.call("/reporting/rewrite", { method: "POST" })).status).toBe(202);
  const done = await rewriteDone(s);
  expect(done).toEqual({ running: false, done: done.total, total: done.total });
  const rewritten = summarized.slice(calls);
  expect(rewritten).toHaveLength(3);
  for (const p of rewritten) expect(p).toContain("NEW SUMMARY PROMPT");
  // From the start of each log, not folded into the old summary.
  for (const p of rewritten) expect(p).not.toContain("Summary so far:");
}, 30_000);

test("one rewrite runs at a time, and one that fails says why", async () => {
  let gate: Promise<void> | undefined;
  let release = () => {};
  const s = makeServer(undefined, undefined, async (prompt) => {
    if (gate) {
      await gate;
      throw new Error("summarizer down");
    }
    return `summary of ${prompt.split("\n").at(-1)}`;
  });
  const { top, worker } = await s.spaceTeam();
  await s.ask(worker, "hello");
  await s.summaries.space(top.id);
  gate = new Promise<void>((r) => (release = r));
  expect((await s.call("/reporting/rewrite", { method: "POST" })).status).toBe(202);
  expect((await s.call("/reporting/rewrite", { method: "POST" })).status).toBe(409);
  expect(await rewriteStatus(s)).toMatchObject({ running: true });
  release();
  expect(await rewriteDone(s)).toMatchObject({ running: false, error: "summarizer down" });
  // The summaries so far stay, so it can be tried again.
  expect(s.summaries.lastWritten(top.id)).toBeTruthy();
  expect(RewriteEstimate.parse(await (await s.call("/reporting/rewrite/estimate")).json()).sessions).toBe(2);
}, 30_000);

test("a rewrite counts each summary once, though new activity writes one again while it runs", async () => {
  let gate: Promise<void> | undefined;
  let release = () => {};
  const s = makeServer(undefined, undefined, async (prompt) => {
    await gate;
    return `summary of ${prompt.split("\n").at(-1)}`;
  });
  const { top, worker } = await s.spaceTeam();
  await s.ask(worker, "hello");
  await s.summaries.space(top.id);
  gate = new Promise<void>((r) => (release = r));
  expect((await s.call("/reporting/rewrite", { method: "POST" })).status).toBe(202);
  // The worker works on while its summary is being rewritten, and a summary of it is asked for.
  await s.ask(worker, "more");
  const again = s.summaries.space(top.id);
  release();
  await again;
  const done = await rewriteDone(s);
  expect(done).toEqual({ running: false, done: done.total, total: done.total });
}, 30_000);

test("saving without choosing an agent leaves the choice as it was", async () => {
  const s = makeServer();
  await s.call("/reporting/summarizer", {
    method: "PUT",
    body: { model: "haiku", timeoutSeconds: 30, concurrency: 1 },
  });
  expect(new SummarizerSetting(s.dirs.config).all().cli).toBeUndefined();
});

test("the machine doing the background work is the user's to pick, of those trusted with it", async () => {
  const s = makeServer();
  expect(await (await s.call("/reporting/machine")).json()).toEqual({ host: "local", machines: [{ name: "local" }] });
  const pick = (host: string, headers?: Record<string, string>) =>
    s.call("/reporting/machine", { method: "PUT", body: { host }, ...(headers && { headers }) });
  expect((await pick("nowhere")).status).toBe(409);
  const { worker } = await s.spaceTeam();
  const agent = { authorization: `Bearer ${s.agentTokens.of(worker)}`, cookie: "" };
  expect((await pick("local", agent)).status).toBe(403);
  expect((await pick("local")).status).toBe(200);
});
