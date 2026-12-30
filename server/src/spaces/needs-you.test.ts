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

/** What a turn's end says beside its reply when that ends with a marker. */
const YOU = { needs: "you" } as const;
const NOTHING = { needs: "nothing" } as const;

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
  let waits = false;
  const needs = new NeedsYou(
    dir,
    spaces,
    agents,
    judge,
    lastReply,
    () => on.request,
    onHold,
    tasks,
    () => waits,
  );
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
    waits: (now: boolean) => {
      waits = now;
    },
    form: () => emit({ type: "waiting", id: "agent", text: "Which?", form: true }),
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

test("the reply's marker decides with no judge, whoever started the turn; the user writing clears it at once", async () => {
  const s = setup();
  await s.end("Should I deploy it?", { by: "agent", ...YOU });
  expect(s.marked()).toBe(true);
  s.user("yes");
  expect(s.marked()).toBe(false);
  await s.end("Run it again?", { by: "user", ...NOTHING });
  expect(s.marked()).toBe(false);
  expect(s.asked).toEqual([]);
});

test("without a marker the judge decides, also on a question, with what the user wrote", async () => {
  const s = setup();
  s.user("what now");
  await s.end("Shall I go on?", { by: "user" });
  expect(s.marked()).toBe(false);
  expect(s.asked[0]?.prompt).toContain("what now");
  await s.answer("Yes.");
  expect(s.marked()).toBe(true);
  // The next visible reply that needs nothing clears it, with no second question.
  await s.end("The other work is done.", { by: "agent" });
  await s.answer("no");
  expect(s.marked()).toBe(false);
  expect(s.asked).toEqual([]);
  expect(s.kept()).toBeUndefined();
});

test("a hidden reply clears the flag only by its marker, and one that needs the user marks it", async () => {
  const s = setup();
  await s.end("Which one?", YOU);
  await s.end("Same as before.", { quiet: true });
  expect(s.marked()).toBe(true);
  await s.end("", { quiet: true, ...NOTHING });
  expect(s.marked()).toBe(false);
  await s.end("Log in for me.", YOU);
  expect(s.marked()).toBe(true);
  expect(s.asked).toEqual([]);
});

test("a marker settles the turns still to be judged before it", async () => {
  const s = setup();
  await s.end("Tell me which.");
  await s.end("Never mind.", NOTHING);
  await s.answer("yes");
  expect(s.marked()).toBe(false);
  expect(s.kept()).toBeUndefined();
});

test("a turn ending while a message of the user's still waits doesn't mark over it", async () => {
  const s = setup();
  s.waits(true);
  s.user("later", true);
  await s.end("Shall I?", YOU);
  expect(s.marked()).toBe(false);
  // Delivered, or cancelled: either way nothing waits any more.
  s.waits(false);
  s.user("later");
  await s.end("Fine, it's still yours to say.", { by: "user", ...YOU });
  expect(s.marked()).toBe(true);
});

test("a turn with nothing to go by changes nothing: failed, stopped, hidden, no reply, or the judge failing", async () => {
  const s = setup();
  await s.end("Which one?", YOU);
  await s.end("Half a", NOTHING, "error: x");
  await s.end("Half a", NOTHING, "cancelled");
  await s.end("Same as before.", { quiet: true });
  await s.end(undefined);
  expect(s.marked()).toBe(true);
  expect(s.asked).toEqual([]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await s.end("News.");
  await s.answer(new Error("too slow"));
  await s.end("News.");
  await s.answer("I can't tell");
  expect(s.marked()).toBe(true);
  log.mockRestore();
});

test("a judgement that comes after the user wrote doesn't mark the space", async () => {
  const s = setup();
  await s.end("Run this command for me.");
  s.user("unrelated");
  await s.answer("yes");
  expect(s.marked()).toBe(false);
});

test("turns are judged in order", async () => {
  const s = setup();
  await s.end("Log in for me.");
  await s.end("Unrelated news.", { by: "agent" });
  expect(s.asked).toHaveLength(1);
  await s.answer("yes");
  expect(s.marked()).toBe(true);
  await s.answer("no");
  expect(s.marked()).toBe(false);
});

test("an agent can't mark its own space ahead of its reply, only clear it", async () => {
  const s = setup();
  s.set(true, "agent");
  // That it asks shows the reply, which then decides.
  expect(s.asksUser).toHaveBeenCalledWith("agent");
  expect(s.marked()).toBe(false);
  await s.end("There's nothing for you to do right now.", NOTHING);
  expect(s.marked()).toBe(false);
  await s.end("Which one?", YOU);
  s.set(false, "agent");
  expect(s.marked()).toBe(false);
  await s.end("You did it all.");
  expect(s.marked()).toBe(false);
  expect(s.asked).toEqual([]);
  // What its reply says is later than what it did.
  s.set(false, "agent");
  await s.end("And the other one?", YOU);
  expect(s.marked()).toBe(true);
});

test("marked by hand, it stays until the user clears it or writes", async () => {
  const s = setup();
  s.set(true);
  await s.end("News.", NOTHING);
  expect(s.marked()).toBe(true);
  s.user("hi");
  expect(s.marked()).toBe(false);
  // Cleared by hand, what was asked is dropped too.
  await s.end("Which one?", YOU);
  s.set(false);
  await s.end("News.");
  await s.answer("no");
  expect(s.marked()).toBe(false);
});

test("a CLI command such as /compact answers nothing, so the marker stays; a skill is a message like any other", async () => {
  const s = setup();
  await s.end("Which one?", YOU);
  s.user("/compact", true);
  s.user("/compact");
  await s.end(undefined, { by: "user" });
  expect(s.marked()).toBe(true);
  s.user("/status-report");
  expect(s.marked()).toBe(false);
});

test("a message that waits clears the marker at once, and is told to the judge once", async () => {
  const s = setup();
  await s.end("Which one?", YOU);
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

test("a new conversation starts with nothing open; one that goes on in another CLI keeps it", async () => {
  const s = setup();
  await s.end("Which one?", YOU);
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
  await before.end("Which one?", YOU);
  await before.end("News.", { by: "agent" });
  const s = setup(before.dir);
  expect(s.marked()).toBe(true);
  expect(s.asked[0]?.prompt).toContain("News.");
  await s.answer("no");
  expect(s.marked()).toBe(false);
});

test("what a marked space asked is known, and since when, until a reply needs nothing", async () => {
  const s = setup();
  s.on.request = "page";
  await s.end("Two ways: a or b.\n\nIt's ready. Which one?", YOU);
  const { at, ...ask } = s.askOf();
  expect(ask).toEqual({
    text: "It's ready. Which one?",
    about: { request: "page" },
  });
  // Said again for the same request, it isn't a new ask.
  await new Promise((r) => setTimeout(r, 5));
  await s.end("Still waiting for which one.", { by: "agent", ...YOU });
  expect(s.askOf().at).toBe(at);
  await s.end("Took a.", { by: "agent", ...NOTHING });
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
  await s.ask(agent, "Which one? <needs-you/>");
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

test("on hold, a marker counts though a turn before it waits for the judge", async () => {
  const held = setup(undefined, undefined, true);
  await held.end("Tell me whether to delete it.");
  await held.end("Shall I delete it?", YOU);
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
  await s.answer("no", "yes");
  expect(s.marked()).toBe(true);
  expect(s.kept().turns).toEqual([]);
});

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
  await s.end("Ready to move them.\n\nShall I?", YOU);
  expect(s.marked()).toBe(true);
  expect(s.askOf()).toMatchObject({ about: { request: "task" }, at: "2027-01-01T00:00:00.000Z" });
});

test("a question form marks the space while it waits", async () => {
  const s = setup();
  s.form();
  expect(s.marked()).toBe(true);
  s.user("the first");
  expect(s.marked()).toBe(false);
  s.form();
  await s.end(undefined, {}, "cancelled");
  expect(s.marked()).toBe(false);
});

// The complaints of docs/tasks/521 and 525.

test("a reply with nothing for the user leaves no flag, whatever the agent marked or blocked", async () => {
  for (const reply of ["There's nothing for you to do right now.", "So it goes into next Monday's batch."]) {
    const s = blocked("A yes in the other space");
    s.set(true, "agent");
    await s.end(reply, NOTHING);
    expect(s.marked()).toBe(false);
  }
});

test("what the user put off doesn't come back, though the task stays blocked and the judge is asked nothing more", async () => {
  for (const more of [NOTHING, {} as Partial<TurnEnd>]) {
    const s = setup();
    await s.end("The page is up. What do you think of it?", YOU);
    s.user("Cool, that's fine for now. I'll give you more feedback later");
    expect(s.marked()).toBe(false);
    await s.end("Sounds good. The page stays as it is until I hear your feedback.", { by: "user", ...more });
    if (!more.needs) await s.answer("no");
    expect(s.marked()).toBe(false);
    expect(s.asked).toEqual([]);
  }
});

test("answered in another space or through a parent, the next reply clears it, also a hidden one", async () => {
  const s = setup();
  await s.end("I need a yes to merge.", YOU);
  await s.end("", { by: "agent", quiet: true, ...NOTHING });
  expect(s.marked()).toBe(false);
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
  await s.end("Painted. Anything else?", { by: "user", ...YOU });
  expect(s.marked()).toBe(true);
  await s.answer(new Unavailable("box is offline"));
  s.user("no");
  s.retry();
  await s.answer("yes");
  expect(unblock).toHaveBeenCalledWith("task");
});
