import { ExchangeTiming, type WaitingRequest } from "@meatspace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversation, type Io, SETTLE_MS, type Seen, type View } from "./controller";
import { newsOf } from "./news";
import { ALLOW_PHRASE, FIRST, hear, prompt } from "./requests";
import { pieces, speakable } from "./speakable";

const permission: WaitingRequest = {
  kind: "permission",
  requestId: "p1",
  toolCall: { toolCallId: "t", title: "rm -rf /tmp/x", rawInput: { description: "Delete the scratch folder" } },
  options: [
    { optionId: "always", name: "Always", kind: "allow_always" },
    { optionId: "once", name: "Allow", kind: "allow_once" },
    { optionId: "no", name: "Deny", kind: "reject_once" },
  ],
};

const question: WaitingRequest = {
  kind: "question",
  requestId: "q1",
  message: "Which database?",
  requestedSchema: {
    type: "object",
    properties: {
      db: {
        type: "string",
        oneOf: [
          { const: "pg", title: "Postgres" },
          { const: "lite", title: "SQLite" },
        ],
      },
      db_custom: { type: "string" },
    },
  },
};

describe("speakable", () => {
  it("says a reply without Markdown, code, addresses or folders", () => {
    const said = speakable(
      "## Done\n\nI fixed `web/src/chat/Chat.tsx:12` in [the PR](https://github.com/a/b/pull/3), commit 9c944e3.\n\n```ts\nconst x = 1;\n```\n\n- See https://example.com/page.\n- yes and/or no, 24/7",
    );
    expect(said).toBe(
      "Done.\nI fixed Chat.tsx in the PR, commit an id.\nCode left out.\nSee a link.\nyes and/or no, 24/7.",
    );
  });

  it("says a styled reply without its tags", () => {
    expect(speakable('<div style="color:teal">\n\n## <mark>Done</mark>\n\n</div>\n<p>All good</p>')).toBe(
      "Done.\nAll good.",
    );
  });

  it("splits a long reply into pieces the voice can manage", () => {
    const out = pieces(`${"A sentence here. ".repeat(60)}`);
    expect(out.length).toBeGreaterThan(3);
    expect(out.every((p) => p.length <= 220)).toBe(true);
    expect(out.join(" ")).toBe("A sentence here. ".repeat(60).trim());
  });
});

describe("answering a permission by voice", () => {
  it("allows once only on the whole phrase", () => {
    expect(hear(permission, FIRST, "Approve permission.")).toMatchObject({ optionId: "once" });
    for (const said of [
      "yes",
      "allow",
      "approve",
      "do not approve permission",
      "approve permission no",
      "always allow",
    ])
      expect(hear(permission, FIRST, said)).toEqual({ kind: "unclear" });
  });

  it("says what would run, and won't allow by voice what it couldn't say", () => {
    const run = (command: string): WaitingRequest => ({
      ...permission,
      toolCall: { toolCallId: "t", kind: "execute", rawInput: { command, description: "Run the tests" } },
    });
    expect(prompt(run("rm -rf /srv/data"), FIRST)).toContain("It is: rm -rf /srv/data");
    for (const command of [`echo ${"x".repeat(300)}`, "ls; rm -rf /srv", "cat a > b", "echo $HOME", "a\nb"])
      expect(hear(run(command), FIRST, ALLOW_PHRASE)).toEqual({ kind: "unclear" });
  });

  it("reads an app approval card's commands, and won't allow arguments it leaves out", () => {
    const card = (extra: object): WaitingRequest => ({
      ...permission,
      toolCall: { toolCallId: "t", kind: "execute", title: "Save the nightly task", ...extra },
    });
    const content = [{ type: "content" as const, content: { type: "text" as const, text: "make deploy" } }];
    expect(prompt(card({ content }), FIRST)).toContain("It is: Save the nightly task. make deploy");
    const unsandboxed = card({ rawInput: { command: "ls", dangerouslyDisableSandbox: true } });
    expect(hear(unsandboxed, FIRST, ALLOW_PHRASE)).toEqual({ kind: "unclear" });
  });

  it("denies, and never ends its prompt on the phrase that allows", () => {
    expect(hear(permission, FIRST, "Deny.")).toMatchObject({ optionId: "no" });
    const asked = prompt(permission, FIRST);
    expect(asked).toContain("Delete the scratch folder");
    expect(asked.endsWith("Your turn.")).toBe(true);
    expect(asked.toLowerCase().indexOf(ALLOW_PHRASE)).toBeLessThan(asked.length - 40);
  });
});

describe("answering a question by voice", () => {
  it.each([
    ["Two.", { db: "lite" }],
    ["option one", { db: "pg" }],
    ["SQLite", { db: "lite" }],
    ["use a text file", { db_custom: "use a text file" }],
  ])("%s", (said, content) => {
    expect(hear(question, FIRST, said)).toMatchObject({ kind: "question", answer: { action: "accept", content } });
  });
});

describe("turns", () => {
  const seen: Seen = { busy: false, background: false, stuck: false, news: [] };
  let views: View[];
  let io: { [K in keyof Io]: ReturnType<typeof vi.fn> };
  let c: Conversation;
  const phase = () => views.at(-1)?.phase;
  const tick = () => vi.advanceTimersByTimeAsync(0);
  const settle = () => vi.advanceTimersByTimeAsync(SETTLE_MS);

  beforeEach(() => {
    vi.useFakeTimers();
    views = [];
    io = {
      say: vi.fn().mockResolvedValue("done"),
      hush: vi.fn(),
      chime: vi.fn(),
      record: vi.fn().mockResolvedValue({ stop: () => Promise.resolve(new Int16Array(16_000)) }),
      transcribe: vi.fn().mockResolvedValue({ text: "hello there", ms: 500, loading: false }),
      timed: vi.fn(),
      send: vi.fn().mockResolvedValue(undefined),
      microphoneProblem: vi.fn().mockReturnValue("The microphone is blocked by this page's server."),
      answerPermission: vi.fn().mockResolvedValue(undefined),
      answerQuestion: vi.fn().mockResolvedValue(undefined),
    };
    c = new Conversation(io as unknown as Io, (v) => views.push(v));
  });
  afterEach(() => {
    c.close();
    vi.useRealTimers();
  });

  it("opens the microphone only once the turn is really over, reading each reply as it comes", async () => {
    c.observe({ ...seen, busy: true, news: [{ id: "1", text: "First part.", reply: true }] });
    await settle();
    expect(io.say).toHaveBeenCalledWith("First part.", expect.any(Function));
    expect(io.record).not.toHaveBeenCalled();
    c.observe({ ...seen, background: true });
    await settle();
    expect(io.record).not.toHaveBeenCalled();
    expect(io.say).toHaveBeenCalledTimes(1);
    // A gap between turns that's shorter than the wait.
    c.observe(seen);
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 100);
    c.observe({ ...seen, busy: true });
    await settle();
    expect(io.record).not.toHaveBeenCalled();
    c.observe(seen);
    // Seeing the same again doesn't start the wait over.
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 100);
    c.observe(seen);
    await vi.advanceTimersByTimeAsync(100);
    expect(phase()).toBe("listening");
  });

  it("still reads what arrived while you were recording, after a discard", async () => {
    c.observe({ ...seen, busy: true });
    c.tap();
    await tick();
    c.observe({ ...seen, news: [{ id: "1", text: "It's done.", reply: true }] });
    c.cancel();
    await tick();
    expect(io.say).toHaveBeenCalledWith("It's done.", expect.any(Function));
  });

  it("sends what you said on a tap, and waits for its turn", async () => {
    c.observe(seen);
    await settle();
    c.tap();
    await tick();
    expect(io.send).toHaveBeenCalledWith("hello there");
    await settle();
    expect(io.record).toHaveBeenCalledTimes(1);
  });

  describe("timings", () => {
    const line = () => io.timed.mock.calls.at(-1)?.[0];
    const reply = (id: string) => ({ id, text: "A reply.", reply: true });
    const say = async () => {
      c.observe({ ...seen, model: "opus", effort: "high", turn: "1" });
      await settle();
      c.tap();
      await tick();
    };

    it("times an exchange from the tap until the microphone opens again, without the words", async () => {
      io.say.mockImplementation((_: string, started?: () => void) => {
        started?.();
        return Promise.resolve("done");
      });
      await say();
      await vi.advanceTimersByTimeAsync(100);
      c.observe({ ...seen, busy: true, turn: "2" });
      await vi.advanceTimersByTimeAsync(100);
      c.observe({ ...seen, busy: true, turn: "2", writing: "w" });
      await vi.advanceTimersByTimeAsync(100);
      c.observe({ ...seen, busy: true, turn: "2", writing: "w", request: permission });
      await vi.advanceTimersByTimeAsync(100);
      c.observe({ ...seen, busy: true, turn: "2", writing: "w", news: [reply("a")] });
      await vi.advanceTimersByTimeAsync(100);
      c.observe({ ...seen, turn: "2", writing: "w", news: [reply("a"), reply("b")] });
      await settle();
      expect(ExchangeTiming.parse({ space: "s", ...line() })).toMatchObject({
        model: "opus",
        effort: "high",
        speech: 1,
        recognize: { ms: 500, loading: false },
        sent: 0,
        firstText: 200,
        turnEnd: 500,
        reading: 400,
        mic: 500 + SETTLE_MS,
        replies: 2,
        requests: [{ kind: "permission", asked: 300, answered: 400 }],
        end: "mic",
      });
      expect(JSON.stringify(io.timed.mock.calls)).not.toContain("hello");
      expect(io.timed).toHaveBeenCalledTimes(1);
    });

    it("records an exchange that doesn't finish", async () => {
      await say();
      c.close();
      expect(line()).toMatchObject({ sent: 0, end: "closed" });
      expect(line()).not.toHaveProperty("turnEnd");
    });

    it("leaves the microphone's time out when you opened it yourself", async () => {
      await say();
      c.observe({ ...seen, turn: "2" });
      c.tap();
      await tick();
      expect(line()).toMatchObject({ turnEnd: 0, end: "tap" });
      expect(line()).not.toHaveProperty("mic");
    });

    it("drops a message that failed to send and was discarded", async () => {
      io.send.mockRejectedValueOnce(new Error("no"));
      await say();
      c.cancel();
      expect(line()).toMatchObject({ end: "dropped" });
    });

    it("records one dropped before it was sent", async () => {
      io.transcribe.mockResolvedValueOnce({ text: "" });
      await say();
      expect(line()).toMatchObject({ end: "dropped" });
    });
  });

  it("doesn't offer talking while a tap wouldn't open the microphone", async () => {
    io.say.mockReturnValue(new Promise(() => {}));
    c.observe({ ...seen, busy: true, request: permission });
    await tick();
    expect(views.at(-1)?.tap).toBe("locked");
  });

  it("reads nothing and opens no microphone while parked, then reads what was cut off", async () => {
    io.say.mockReturnValueOnce(new Promise(() => {}));
    c.observe({ ...seen, news: [{ id: "1", text: "Long.", reply: true }] });
    c.park(true);
    await settle();
    expect(io.hush).toHaveBeenCalled();
    expect(io.say).toHaveBeenCalledTimes(1);
    expect(io.record).not.toHaveBeenCalled();
    c.park(false);
    await tick();
    expect(io.say).toHaveBeenCalledTimes(2);
    await settle();
    expect(phase()).toBe("listening");
  });

  it("says nothing more once parked, not even what was being read aside", async () => {
    io.send.mockRejectedValueOnce(new Error("no"));
    c.observe(seen);
    await settle();
    c.tap();
    await tick();
    io.say.mockReturnValueOnce(new Promise(() => {}));
    const news = [
      { id: "1", text: "One.", reply: true },
      { id: "2", text: "Two.", reply: true },
    ];
    c.observe({ ...seen, news });
    c.park(true);
    await tick();
    expect(io.say).not.toHaveBeenCalledWith("Two.");
  });

  it("doesn't redraw for what changes nothing", () => {
    c.observe(seen);
    const drawn = views.length;
    c.observe({ ...seen });
    expect(views).toHaveLength(drawn);
  });

  it("keeps a message that wasn't sent, to try again", async () => {
    io.send.mockRejectedValueOnce(new Error("no"));
    c.observe(seen);
    await settle();
    c.tap();
    await tick();
    expect(phase()).toBe("failed");
    expect(io.say).toHaveBeenLastCalledWith(expect.stringContaining("wasn't sent"));
    c.tap();
    await tick();
    expect(io.send).toHaveBeenCalledTimes(2);
  });

  it("doesn't send what's cancelled, nor reopen the microphone by itself", async () => {
    c.observe(seen);
    await settle();
    c.cancel();
    await settle();
    expect(io.send).not.toHaveBeenCalled();
    expect(io.record).toHaveBeenCalledTimes(1);
  });

  it("reads a permission and leaves it waiting until the answer is clear", async () => {
    io.transcribe.mockResolvedValueOnce({ text: "yeah sure" }).mockResolvedValueOnce({ text: "approve permission" });
    c.observe({ ...seen, busy: true, request: permission });
    await settle();
    expect(phase()).toBe("listening");
    c.tap();
    await tick();
    await settle();
    expect(io.answerPermission).not.toHaveBeenCalled();
    c.tap();
    await tick();
    expect(io.answerPermission).toHaveBeenCalledWith("p1", "once");
    expect(io.send).not.toHaveBeenCalled();
  });

  it("never takes what you say for the answer to a request you haven't heard", async () => {
    io.say.mockReturnValueOnce(new Promise(() => {}));
    c.observe({ ...seen, busy: true, news: [{ id: "1", text: "Long.", reply: true }] });
    c.observe({ ...seen, busy: true, request: permission, news: [{ id: "1", text: "Long.", reply: true }] });
    c.tap();
    await tick();
    expect(io.say).toHaveBeenLastCalledWith(expect.stringContaining("Permission needed"));
  });

  it("keeps the microphone shut while the page is hidden", async () => {
    c.hidden(true);
    c.observe(seen);
    await settle();
    expect(io.record).not.toHaveBeenCalled();
    c.hidden(false);
    await settle();
    expect(phase()).toBe("listening");
  });

  it("says it's too late to cancel what's been sent", async () => {
    io.send.mockReturnValueOnce(new Promise(() => {}));
    c.observe(seen);
    await settle();
    c.tap();
    await tick();
    c.cancel();
    await tick();
    expect(io.say).toHaveBeenLastCalledWith(expect.stringContaining("already sent"));
  });

  it("says why the microphone can't be used", async () => {
    io.record.mockRejectedValueOnce(new Error("no"));
    c.observe(seen);
    await settle();
    expect(io.say).toHaveBeenLastCalledWith("The microphone is blocked by this page's server.");
    expect(views.at(-1)?.problem).toContain("blocked");
  });

  it("leaves speech discarded while it was still being decoded out of the next message", async () => {
    let decoded = (_: Int16Array) => {};
    io.record.mockResolvedValueOnce({ stop: () => new Promise<Int16Array>((resolve) => (decoded = resolve)) });
    c.observe(seen);
    await settle();
    c.tap();
    c.cancel();
    decoded(new Int16Array(32_000));
    await tick();
    c.tap();
    await tick();
    c.tap();
    await tick();
    expect(io.transcribe).toHaveBeenCalledTimes(1);
    expect(io.transcribe.mock.calls[0]?.[0]).toHaveLength(16_000);
  });

  it("stops reading on a tap and listens", async () => {
    io.say.mockReturnValueOnce(new Promise(() => {}));
    c.observe({ ...seen, busy: true, news: [{ id: "1", text: "Long.", reply: true }] });
    c.tap();
    await tick();
    expect(io.hush).toHaveBeenCalled();
    expect(phase()).toBe("listening");
  });
});

describe("what's read", () => {
  const reply = (at: string, text: string, history = false) => ({
    history,
    at,
    item: { kind: "message" as const, role: "agent" as const, content: [{ type: "text" as const, text }] },
  });
  const session = { state: "idle" } as Parameters<typeof newsOf>[1];

  it("is what's new since the mode opened, once it's whole", () => {
    const items = [reply("1", "Old."), reply("3", "Replayed.", true), reply("4", "New."), reply("5", "Half")];
    const texts = (s: typeof session) => newsOf(items, s, "2").map((n) => n.text);
    expect(texts(session)).toEqual(["New.", "Half."]);
    expect(texts({ ...session, ownTurn: true } as typeof session)).toEqual(["New."]);
  });
});
