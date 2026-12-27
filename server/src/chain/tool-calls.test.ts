import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { expect, test, vi } from "vitest";
import { callApi } from "../agent-api/call";
import { asCall, currentCall } from "../agents/holder/current-call";
import { approved, ToolCalls } from "./tool-calls";

const dir = () => mkdtempSync(join(tmpdir(), "meatspace-calls-"));
const fileOf = (d: string) => join(d, "tool-calls.jsonl");
const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;
const answer = async (run: () => unknown): Promise<CallToolResult> => ({
  content: [{ type: "text", text: String(await run()) }],
});
const what = { session: "s", tool: "make" };

/** A call as the holder's client runs it; `answered` and `gone` are what the holder says of it. */
function makeCall(id = "call", host = "host", params: unknown = { arguments: { name: "x" } }) {
  const control = new AbortController();
  const then: (() => void)[] = [];
  const context = {
    id,
    host,
    params,
    signal: control.signal,
    onceAnswered: (told: () => void) => void then.push(told),
  };
  return {
    in: <T>(run: () => T) => asCall(context, run),
    answered: () => {
      for (const told of then) told();
    },
    gone: () => control.abort(new Error("gone")),
  };
}
const once = (calls: ToolCalls, call: ReturnType<typeof makeCall>, run: () => unknown, is = what) =>
  call.in(() => calls.once(is, run, answer));

test("a call that finished before the restart gives its result again, without running", async () => {
  const d = dir();
  const run = vi.fn(() => "made");
  await once(new ToolCalls(d), makeCall(), run);
  const after = new ToolCalls(d);
  after.attached("host", ["call"]);
  const again = makeCall();
  expect(text(await once(after, again, run))).toBe("made");
  expect(run).toHaveBeenCalledTimes(1);
  // Once the agent has it, it's forgotten, also by the next server.
  again.answered();
  expect(readFileSync(fileOf(d), "utf8")).toContain('"gone":true');
  await once(new ToolCalls(d), makeCall(), run);
  expect(run).toHaveBeenCalledTimes(2);
});

test("a call cut off halfway is never run again: the agent is told to check", async () => {
  const d = dir();
  void once(new ToolCalls(d), makeCall(), () => new Promise(() => undefined));
  const run = vi.fn();
  const result = await once(new ToolCalls(d), makeCall(), run);
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("check before you try again");
  expect(run).not.toHaveBeenCalled();
});

test("it's written down before it does anything, and if it can't be, it isn't done", async () => {
  const d = dir();
  await once(new ToolCalls(d), makeCall(), () => expect(readFileSync(fileOf(d), "utf8")).toContain('"call":"call"'));
  const run = vi.fn();
  const broken = new ToolCalls(join(d, "nowhere"));
  await expect(once(broken, makeCall(), run)).rejects.toThrow("ENOENT");
  expect(run).not.toHaveBeenCalled();
});

test("another session, tool, input or machine under the same id gets nothing of the first's, and runs nothing", async () => {
  const d = dir();
  await once(new ToolCalls(d), makeCall(), () => "secret");
  const run = vi.fn();
  const after = new ToolCalls(d);
  for (const is of [
    { ...what, session: "other" },
    { ...what, tool: "other" },
  ])
    expect(JSON.stringify(await once(after, makeCall(), run, is))).not.toContain("secret");
  for (const call of [makeCall("call", "elsewhere"), makeCall("call", "host", { arguments: { name: "y" } })])
    expect(JSON.stringify(await once(after, call, run))).not.toContain("secret");
  expect(run).not.toHaveBeenCalled();
});

test("a result too long to keep reaches the agent, and one that asks again hears it was done", async () => {
  const d = dir();
  const long = "x".repeat(1_100_000);
  expect(text(await once(new ToolCalls(d), makeCall(), () => long))).toHaveLength(long.length);
  expect(readFileSync(fileOf(d), "utf8").length).toBeLessThan(1000);
  const again = await once(new ToolCalls(d), makeCall(), () => "again");
  expect(text(again)).toContain("This was done");
});

test("calls no longer open in a machine's holder are forgotten; another machine's stay", async () => {
  const d = dir();
  const calls = new ToolCalls(d);
  for (const [id, host] of [
    ["a", "one"],
    ["b", "one"],
    ["c", "two"],
  ] as const)
    await once(calls, makeCall(id, host), () => id);
  const after = new ToolCalls(d);
  after.attached("one", ["b"]);
  const kept = new ToolCalls(d);
  const run = () => "ran again";
  expect(text(await once(kept, makeCall("a", "one"), run))).toBe("ran again");
  expect(text(await once(kept, makeCall("b", "one"), run))).toBe("b");
  expect(text(await once(kept, makeCall("c", "two"), run))).toBe("c");
});

test("a call the agent gave up on before it began does nothing; one given up on later leaves nothing behind", async () => {
  const d = dir();
  const calls = new ToolCalls(d);
  const early = makeCall();
  early.gone();
  const run = vi.fn();
  await expect(once(calls, early, run)).rejects.toThrow("gone");
  expect(run).not.toHaveBeenCalled();
  const late = makeCall();
  await once(calls, late, () => late.gone());
  expect(readFileSync(fileOf(d), "utf8").trim().split("\n").at(-1)).toContain('"gone":true');
});

test("half a line, or one that isn't ours, doesn't lose the others", async () => {
  const d = dir();
  await once(new ToolCalls(d), makeCall(), () => "made");
  writeFileSync(fileOf(d), `nonsense\n${readFileSync(fileOf(d), "utf8")}{"call":"b","ho`);
  expect(text(await once(new ToolCalls(d), makeCall(), () => "again"))).toBe("made");
});

test("a call that waits for the user's yes hasn't begun: the next server asks again", async () => {
  const d = dir();
  void once(new ToolCalls(d), makeCall(), () => approved(() => new Promise(() => undefined)));
  const saved = vi.fn(() => "saved");
  const run = async () => ((await approved(async () => true)) ? saved() : "no");
  expect(text(await once(new ToolCalls(d), makeCall(), run))).toBe("saved");
  expect(saved).toHaveBeenCalledTimes(1);
});

test("after the yes it has begun, also when the approval is asked within app_api", async () => {
  const d = dir();
  const api = {
    tokenOf: () => "t",
    fetch: async () => {
      if (await approved(async () => true)) await new Promise(() => undefined);
      return new Response();
    },
  };
  const call = () => callApi(api, "s", { method: "POST", path: "/api/save", body: {} });
  void once(new ToolCalls(d), makeCall(), call);
  await vi.waitFor(() => expect(readFileSync(fileOf(d), "utf8").trim().split("\n")).toHaveLength(3));
  expect(text(await once(new ToolCalls(d), makeCall(), call))).toContain("check before you try again");
});

test("a yes that comes when the agent has given up does nothing, and the question gets the signal of that", async () => {
  const calls = new ToolCalls(dir());
  const call = makeCall();
  const did = vi.fn();
  const result = once(calls, call, async () => {
    await approved(async (signal) => {
      call.gone();
      return signal?.aborted === true;
    });
    did();
  });
  await expect(result).rejects.toThrow("gone");
  expect(did).not.toHaveBeenCalled();
});

test("a stop waits for what's running and its result, not for the user, nor longer than it may", async () => {
  const d = dir();
  const calls = new ToolCalls(d);
  let finish!: (value: string) => void;
  void once(calls, makeCall("slow"), () => new Promise((r) => (finish = r)));
  void once(calls, makeCall("asks"), () => approved(() => new Promise(() => undefined)));
  let over = false;
  const finished = calls.finished(60_000).then(() => (over = true));
  await new Promise((r) => setTimeout(r, 20));
  expect(over).toBe(false);
  finish("done");
  await finished;
  expect(readFileSync(fileOf(d), "utf8")).toContain("done");

  void once(calls, makeCall("stuck"), () => new Promise(() => undefined));
  await calls.finished(20);
});

test("what runs outside a call just runs", async () => {
  const calls = new ToolCalls(dir());
  expect(text(await calls.once(what, () => currentCall() ?? "none", answer))).toBe("none");
});
