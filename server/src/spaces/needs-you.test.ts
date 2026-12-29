import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentSession, HOME_SPACE_ID } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentEvent, AgentManager } from "../agents/manager";
import type { TurnEnd } from "../agents/session";
import { Unavailable } from "../background/machine";
import { makeServer, stopServers, until } from "../chain/testing/server";
import { NeedsYou } from "./needs-you";
import { SpaceStore } from "./store";

afterEach(stopServers);

/** The keeper over a real space store; `agent` is the session of the space it's about, and `judge` answers in the test's order. */
function setup(
  dir = mkdtempSync(join(tmpdir(), "meatspace-needs-")),
  lastReply?: () => string | undefined,
  onHold = false,
  tasks?: ConstructorParameters<typeof NeedsYou>[7],
) {
  const spaces = new SpaceStore(dir, () => ({}));
  const space =
    spaces.list().find((s) => s.parentId === HOME_SPACE_ID) ??
    spaces.create({ parentId: HOME_SPACE_ID, name: "Work", settings: {} });
  const on: { request?: string } = {};
  let emit: (e: AgentEvent) => void = () => {};
  const asksUser = vi.fn();
  const agents = {
    on: (listener: typeof emit) => {
      emit = listener;
      return () => {};
    },
    get: (id: string) =>
      id === "agent"
        ? { spaceId: space.id }
        : id === "other CLI"
          ? { spaceId: space.id, handover: "so far" }
          : undefined,
    asksUser,
  } as unknown as AgentManager;
  const asked: { prompt: string; answer: (text: string | Error) => void }[] = [];
  const judge = (prompt: string) =>
    new Promise<string>((resolve, reject) =>
      asked.push({ prompt, answer: (a) => (typeof a === "string" ? resolve(a) : reject(a)) }),
    );
  const needs = new NeedsYou(dir, spaces, agents, judge, lastReply, () => on.request, onHold, tasks);
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    dir,
    spaces,
    space,
    asked,
    asksUser,
    /** The request the space is on. */
    on,
    askOf: () => needs.askOf(space.id),
    judging: () => needs.isJudging(space.id),
    retry: () => needs.retry(),
    marked: () => spaces.get(space.id).settings.needsYou ?? false,
    set: (needsYou: boolean, by?: string) => spaces.change(space.id, { settings: { needsYou } }, by),
    kept: () => JSON.parse(readFileSync(join(dir, "needs-you.json"), "utf8"))[space.id],
    user: (text: string, waiting?: true) => emit({ type: "user_message", id: "agent", text, waiting }),
    ended: (replacedBy?: string) =>
      emit({ type: "ended", id: "old", session: { spaceId: space.id } as AgentSession, replacedBy }),
    end: async (reply: string | undefined, more: TurnEnd = {}, stopReason = "end_turn") => {
      emit({ type: "turn_end", id: "agent", stopReason, fromUser: false, update: true, reply, ...more });
      await settle();
    },
    /** Answers the judge's next questions, oldest first. */
    answer: async (...answers: (string | Error)[]) => {
      for (const a of answers) {
        const next = await until(() => asked.shift(), "the judge being asked");
        next.answer(a);
        await settle();
      }
    },
  };
}

test("a reply that ends on a question marks the space without the judge; the user writing clears it at once", async () => {
  const s = setup();
  await s.end("Done.\n\n**Should I deploy it?**", { by: "user" });
  expect(s.marked()).toBe(true);
  expect(s.asked).toEqual([]);
  s.user("yes");
  expect(s.marked()).toBe(false);
});

test("a question mark in a link, in code or before the last paragraph isn't a question at the end", async () => {
  const s = setup();
  await s.end("Is it done? Yes.\n\nSee [it](/x?a=1), https://x.test/?b and `c?`.");
  expect(s.marked()).toBe(false);
  await s.answer("no");
  expect(s.marked()).toBe(false);
});

test("without a question at the end the judge decides", async () => {
  const s = setup();
  await s.end("It waits for your approval.");
  await s.answer("Yes.");
  expect(s.marked()).toBe(true);
});

test("one agent's question to another goes to the judge", async () => {
  const s = setup();
  await s.end("Which branch should I use?", { by: "agent" });
  expect(s.marked()).toBe(false);
  expect(s.asked[0]?.prompt).toContain("answers another agent");
  await s.answer("no");
  expect(s.marked()).toBe(false);
});

test("what was asked stays open through turns about something else, until it's settled", async () => {
  const s = setup();
  await s.end("Please run `x` for me?");
  // Another agent's report.
  await s.end("The other work is done.", { by: "agent" });
  await s.answer("no", "no");
  expect(s.marked()).toBe(true);
  // The user writes about something else: off while the agent works, then on again.
  s.user("what does x do");
  expect(s.marked()).toBe(false);
  await s.end("It lists files.", { by: "user" });
  expect(s.asked[0]?.prompt).toContain("what does x do");
  await s.answer("no");
  expect(s.asked[0]?.prompt).toContain("Please run `x`");
  await s.answer("no");
  expect(s.marked()).toBe(true);
  s.user("ran it");
  await s.end("Thanks.", { by: "user" });
  await s.answer("no", "yes");
  expect(s.marked()).toBe(false);
  expect(s.kept()).toBeUndefined();
});

test("a turn with nothing to go by changes nothing: failed, stopped, hidden, no reply, or the judge failing", async () => {
  const s = setup();
  await s.end("Which one?");
  await s.end("Half a", {}, "error: x");
  await s.end("Half a", {}, "cancelled");
  await s.end("Same as before.", { quiet: true });
  await s.end(undefined);
  expect(s.marked()).toBe(true);
  expect(s.asked).toEqual([]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await s.end("News.");
  await s.answer(new Error("too slow"));
  await s.end("News.");
  await s.answer("no", "I can't tell");
  expect(s.marked()).toBe(true);
  s.user("the first");
  await s.end("On it.", { by: "user" });
  await s.answer(new Error("too slow"));
  expect(s.marked()).toBe(false);
  log.mockRestore();
});

test("a judgement that comes after the user wrote doesn't mark the space, but what it found is still open", async () => {
  const s = setup();
  await s.end("Run this command for me.");
  s.user("unrelated");
  await s.answer("yes");
  expect(s.marked()).toBe(false);
  await s.end("Here's that.", { by: "user" });
  await s.answer("no", "no");
  expect(s.marked()).toBe(true);
});

test("turns are judged in order, each from what the one before left open", async () => {
  const s = setup();
  await s.end("Log in for me.");
  await s.end("Unrelated news.", { by: "agent" });
  expect(s.asked).toHaveLength(1);
  await s.answer("yes", "no");
  expect(s.asked[0]?.prompt).toContain("Log in for me.");
  await s.answer("no");
  expect(s.marked()).toBe(true);
});

test("an agent can't mark its own space ahead of its reply, only clear it", async () => {
  const s = setup();
  s.set(true, "agent");
  // That it asks shows the reply, which then decides.
  expect(s.asksUser).toHaveBeenCalledWith("agent");
  expect(s.marked()).toBe(false);
  await s.end("There's nothing for you to do right now.");
  await s.answer("no");
  expect(s.marked()).toBe(false);
  await s.end("Which one?");
  s.set(false, "agent");
  expect(s.marked()).toBe(false);
  await s.end("You did it all.");
  expect(s.marked()).toBe(false);
  expect(s.asked).toEqual([]);
  // A question at the end still counts.
  s.set(false, "agent");
  await s.end("And the other one?");
  expect(s.marked()).toBe(true);
});

test("marked by hand, it stays until the user clears it or writes", async () => {
  const s = setup();
  s.set(true);
  await s.end("News.");
  await s.answer("no");
  expect(s.marked()).toBe(true);
  s.user("hi");
  expect(s.marked()).toBe(false);
  // Cleared by hand, what was asked is dropped too.
  await s.end("Which one?");
  s.set(false);
  await s.end("News.");
  await s.answer("no");
  expect(s.marked()).toBe(false);
});

test("a CLI command such as /compact answers nothing, so the marker stays; a skill is a message like any other", async () => {
  const s = setup();
  await s.end("Which one?");
  s.user("/compact", true);
  s.user("/compact");
  await s.end(undefined, { by: "user" });
  expect(s.marked()).toBe(true);
  s.user("/status-report");
  expect(s.marked()).toBe(false);
});

test("a message that waits clears the marker at once, and is told to the judge once", async () => {
  const s = setup();
  await s.end("Which one?");
  s.user("the first", true);
  expect(s.marked()).toBe(false);
  s.user("the first");
  await s.end("On it.", { by: "user" });
  expect(s.asked[0]?.prompt.split("the first")).toHaveLength(2);
});

test("the user's own click during a turn beats what the agent said before it, both ways", async () => {
  const s = setup();
  s.set(true);
  s.set(false);
  await s.end("All done.");
  await s.answer("no");
  expect(s.marked()).toBe(false);
  s.set(false, "agent");
  s.set(true);
  await s.end("All done.");
  await s.answer("no");
  expect(s.marked()).toBe(true);
});

test("marked by hand, a question asked and settled meanwhile doesn't clear it", async () => {
  const s = setup();
  s.set(true);
  await s.end("Which one?");
  await s.end("Never mind, I found it.");
  await s.answer("no", "yes");
  expect(s.marked()).toBe(true);
});

test("a new conversation starts with nothing open; one that goes on in another CLI keeps it", async () => {
  const s = setup();
  await s.end("Which one?");
  s.ended("other CLI");
  expect(s.marked()).toBe(true);
  s.ended("agent");
  expect(s.marked()).toBe(false);
  s.user("something new");
  await s.end("Done.", { by: "user" });
  await s.answer("no");
  expect(s.asked).toEqual([]);
  expect(s.marked()).toBe(false);
  s.set(true);
  s.ended("agent");
  expect(s.marked()).toBe(true);
});

test("a restart keeps what was asked and judges the turn it cut off", async () => {
  const before = setup();
  await before.end("Which one?");
  await before.end("News.", { by: "agent" });
  const s = setup(before.dir);
  await s.answer("no");
  expect(s.asked[0]?.prompt).toContain("Which one?");
  await s.answer("yes");
  expect(s.marked()).toBe(false);
});

test("what a marked space asked is known, and since when, until it's settled", async () => {
  const s = setup();
  s.on.request = "page";
  await s.end("Two ways: a or b.\n\nIt's ready. Which one?", { by: "user" });
  const { at, ...ask } = s.askOf();
  expect(ask).toEqual({
    text: "It's ready. Which one?",
    about: { request: "page" },
  });
  expect(at).toBeDefined();
  // Other news leaves it as it was, whatever that's about.
  s.on.request = "list";
  await s.end("The other work is done.", { by: "agent" });
  await s.answer("no", "no");
  expect(s.askOf()).toEqual({ at, ...ask });
  await s.end("Took a.", { by: "agent" });
  await s.answer("no", "yes");
  expect(s.askOf()).toEqual({});
  s.set(true);
  expect(s.askOf()).toEqual({ at: expect.any(String), byHand: true });
});

test("a space marked before what it asked was kept takes that from its agent's last reply", () => {
  const before = setup();
  before.spaces.markNeedsYou(before.space.id, true);
  writeFileSync(join(before.dir, "needs-you.json"), "{}");
  expect(setup(before.dir, () => "Built it.\n\nMay I merge?").askOf()).toMatchObject({ text: "May I merge?" });
});

test("on a real server: marked by a question, cleared by the user's message, not marked by its agent through the API", async () => {
  const judged: string[] = [];
  const s = makeServer(undefined, undefined, undefined, undefined, {
    judge: async (prompt) => {
      judged.push(prompt);
      return "no";
    },
  });
  const space = await s.createSpace("Work");
  const agent = await s.startSpace(space);
  const marked = () => s.spaces.get(space.id).settings.needsYou ?? false;
  await until(() => judged.length === 1, "the first turn judged");
  expect(judged[0]).toContain("<message>\nhi\n</message>");
  await s.ask(agent, "Which one?");
  await until(marked, "marked");
  const patch = { method: "PATCH", path: `/api/spaces/${space.id}`, body: { settings: { needsYou: true } } };
  await s.prompt(agent, "wait");
  await until(() => !marked(), "cleared while the turn runs");
  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  await s.idle(agent);
  // Another agent's message says so in the log, for a turn that's resumed after a restart.
  s.chain.send({ to: agent, from: agent, kind: "message", text: "hi" });
  await until(async () => (await s.activityOf(agent)).some((e) => e.type === "prompt" && e.byAgent), "its message");
  await s.idle(agent);
  await s.result(agent, "app_api", patch);
  // Only a reply marks it: that it asks is in the log, so that reply shows.
  expect(marked()).toBe(false);
  expect((await s.activityOf(agent)).some((e) => e.type === "needs_you")).toBe(true);
}, 30_000);

test("on hold, a turn the judge must decide waits for the start after it", async () => {
  const held = setup(undefined, undefined, true);
  await held.end("Tell me whether to delete it.");
  expect(held.asked).toEqual([]);
  expect(held.marked()).toBe(false);
  const next = setup(held.dir);
  await until(() => next.asked.length, "the judge being asked");
});

test("on hold, a plain question marks the space though a turn before it waits for the judge", async () => {
  const held = setup(undefined, undefined, true);
  await held.end("Tell me whether to delete it.");
  await held.end("Shall I delete it?");
  await until(held.marked, "the mark");
  expect(held.asked).toEqual([]);
});

test("a turn waits while the machine that judges is away, and is judged when it's back, in order", async () => {
  const s = setup();
  await s.end("First.");
  await s.answer(new Unavailable("box is offline"));
  await s.end("Say the word.");
  await s.answer(new Unavailable("box is offline"));
  expect(s.kept().turns.map((t: { reply: string }) => t.reply)).toEqual(["First.", "Say the word."]);
  expect(s.judging()).toBe(false);
  s.retry();
  await s.answer("yes", "no", "no");
  expect(s.marked()).toBe(true);
  expect(s.kept().turns).toEqual([]);
});

// The complaints of 2026-12-28 (docs/tasks/521_NEEDS_YOU_FOLLOWS_THE_REPLY.md).

/** The setup with one task the tracker has as blocked, by its agent in the turn that's running. */
function blocked(what: string) {
  const unblock = vi.fn();
  const tasks = {
    blockedIn: () => [{ id: "task", what, at: "2027-01-01T00:00:00.000Z" }],
    turnBegan: () => "2026-01-01T00:00:00.000Z",
    unblock,
  };
  return { ...setup(undefined, undefined, false, tasks), unblock };
}

test("the flag doesn't come on before the reply that asks: blocking a task marks nothing", async () => {
  const s = blocked("A yes to move the sessions");
  expect(s.marked()).toBe(false);
  await s.end("Ready to move them.\n\nShall I?");
  expect(s.marked()).toBe(true);
  expect(s.askOf()).toMatchObject({ about: { request: "task" }, at: "2027-01-01T00:00:00.000Z" });
});

test("a reply with nothing for the user leaves no flag, whatever the agent marked or blocked", async () => {
  for (const reply of ["There's nothing for you to do right now.", "So it goes into next Monday's batch."]) {
    const s = blocked("A yes in the other space");
    s.set(true, "agent");
    await s.end(reply);
    await s.answer("no");
    expect(s.marked()).toBe(false);
  }
});

test("a later turn the user wrote in ends a block only if it shows it's over", async () => {
  for (const [sign, ended] of [
    ["no", 0],
    ['yes: "Blue it is"', 1],
  ] as const) {
    const unblock = vi.fn();
    const tasks = {
      blockedIn: () => [{ id: "task", what: "Pick a color", at: "2026-01-01T00:00:00.000Z" }],
      turnBegan: () => "2026-02-01T00:00:00.000Z",
      unblock,
    };
    const s = setup(undefined, undefined, false, tasks);
    s.user("something");
    await s.end("Done.", { by: "user" });
    await s.answer("no", sign);
    expect(s.asked).toEqual([]);
    expect(unblock).toHaveBeenCalledTimes(ended);
  }
});

test("a question marks the space though a block's check waits for the judge, which is kept", async () => {
  const unblock = vi.fn();
  const tasks = {
    blockedIn: () => [{ id: "task", what: "Pick a color", at: "2026-01-01T00:00:00.000Z" }],
    turnBegan: () => "2026-02-01T00:00:00.000Z",
    unblock,
  };
  const s = setup(undefined, undefined, false, tasks);
  s.user("blue");
  await s.end("Painted. Anything else?", { by: "user" });
  expect(s.marked()).toBe(true);
  await s.answer(new Unavailable("box is offline"));
  s.user("no");
  s.retry();
  await s.answer("yes");
  expect(unblock).toHaveBeenCalledWith("task");
});
