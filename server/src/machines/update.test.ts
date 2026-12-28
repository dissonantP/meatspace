import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineInfo } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { AgentTokens } from "../agent-api/tokens";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { ScriptToken, scriptTokenPath } from "../auth/script-token";
import { makeTestAuth, sessionCookie } from "../auth/testing";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import type { Machines } from "./machines";
import { CantUpdate, ClientUpdates, lastWords, runInstaller } from "./update";

const dir = () => mkdtempSync(join(tmpdir(), "update-"));
function installer(script: string) {
  const file = join(dir(), "client.sh");
  writeFileSync(file, script);
  return file;
}
const done = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 20 });

const box: MachineInfo = { name: "box", connected: true, updateAvailable: true, claudeAccounts: true };

function updates(script: string, { prefix = ["env"], ms }: { prefix?: string[]; ms?: number } = {}) {
  const machines = { prefixOf: () => prefix, keepAwake: vi.fn(), tryNow: vi.fn(async () => undefined) };
  const it = new ClientUpdates({ ...machines, list: () => [box] }, installer(script), ms);
  return { it, machines };
}

test("a shell on the machine gets the installer, with no argument from anyone else", async () => {
  const out = join(dir(), "args");
  const { it, machines } = updates(`printf '%s ' "$@" > '${out}'`);
  it.start(box);
  expect(it.of(box)).toEqual({ state: "running" });
  await done(() => expect(it.of(box)).toEqual({ state: "ran" }));
  expect(readFileSync(out, "utf8").trim()).toBe("");
  expect(machines.tryNow).toHaveBeenCalledWith("box");
});

test("a client that was never asked gets --claude-accounts, as the command shown has", async () => {
  const out = join(dir(), "args");
  const { it } = updates(`printf '%s ' "$@" > '${out}'`);
  it.start({ ...box, claudeAccounts: undefined });
  await done(() => expect(it.of(box)?.state).toBe("ran"));
  expect(readFileSync(out, "utf8").trim()).toBe("--claude-accounts");
});

test("a failed one says why in the command's own words", async () => {
  const { it, machines } = updates(`echo Getting Node\necho 'This needs curl.' >&2\nexit 1`);
  it.start(box);
  await done(() => expect(it.of(box)).toEqual({ state: "failed", said: "This needs curl." }));
  expect(machines.tryNow).not.toHaveBeenCalled();
});

test("a command that ends well without running the installer didn't update anything", async () => {
  // As an SSH key limited to `attach` does: the script is only input to something else.
  const limited = join(dir(), "limited");
  writeFileSync(limited, "#!/bin/sh\ncat > /dev/null\n", { mode: 0o755 });
  const said = await runInstaller([limited], installer("echo hi"), []);
  expect(said).toMatch(/without running the installer/);
});

test("one that hangs is ended at the time limit, with what it started", async () => {
  const pid = join(dir(), "pid");
  const said = await runInstaller(["env"], installer(`echo Waiting >&2\nsleep 60 & echo $! > '${pid}'\nwait`), [], 500);
  expect(said).toBe("Waiting\nIt took too long, so Meatspace stopped waiting.");
  await done(() => expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow());
});

test("one at a time per machine, and only where there's an update", async () => {
  const { it } = updates("sleep 0.3");
  it.start(box);
  expect(() => it.start(box)).toThrow(CantUpdate);
  it.start({ ...box, name: "other" });
  expect(() => it.start({ ...box, name: "current", updateAvailable: false })).toThrow(CantUpdate);
  expect(() => it.start({ ...box, name: "away", connected: false })).toThrow(CantUpdate);
  expect(() => it.start({ name: "bare", connected: false, needs: "install" })).toThrow(CantUpdate);
  await done(() => expect(it.of(box)?.state).toBe("ran"));
  it.start(box);
  await done(() => expect([it.of(box)?.state, it.of({ ...box, name: "other" })?.state]).toEqual(["ran", "ran"]));
});

test("an old result goes once it says nothing any more", async () => {
  const now = { ...box, updateAvailable: false };
  const failing = updates("exit 1").it;
  failing.start(box);
  await done(() => expect(failing.of(box)?.state).toBe("failed"));
  // Updated by hand.
  expect(failing.of(now)).toBeUndefined();
  const working = updates("true").it;
  working.start(box);
  await done(() => expect(working.of(box)?.state).toBe("ran"));
  expect(working.of(now)?.state).toBe("ran");
  // A release after that one.
  expect(working.of(box)).toBeUndefined();
});

test("one that ran but left the old version there fails after a while", async () => {
  const machines = { prefixOf: () => ["env"], keepAwake: () => undefined, tryNow: async () => undefined };
  const it = new ClientUpdates({ ...machines, list: () => [box] }, installer("true"), undefined, 100);
  it.start(box);
  await done(() => expect(it.of(box)?.state).toBe("failed"));
  expect(it.of(box)?.said).toMatch(/still on the old version/);
});

test("what's shown of the output is short and has no secrets in it", () => {
  const said = lastWords(
    [
      "npm error GET https://me:hunter2@registry.example.com/x",
      "npm error //registry.example.com/:_authToken=abc123",
      "Authorization: Bearer abcdefghij",
      "key sk-ant-REDACTED \u001b[31mred",
    ].join("\n"),
  );
  for (const secret of ["hunter2", "abc123", "abcdefghij", "api03", "\u001b"]) expect(said).not.toContain(secret);
  expect(said).toContain("registry.example.com/x");
  expect(lastWords(Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n")).split("\n")).toHaveLength(12);
  expect(lastWords("x".repeat(7000)).length).toBe(1500);
});

test("only the user's login starts one: no agent's token, no script token, no other origin", async () => {
  const auth = await makeTestAuth();
  const agentTokens = new AgentTokens(() => true);
  const out = join(dir(), "ran");
  const machines = {
    list: () => [box],
    prefixOf: () => ["env"],
    keepAwake: () => undefined,
    tryNow: async () => undefined,
  } as unknown as Machines;
  const test = makeTestAgents();
  const config = dir();
  const scriptToken = new ScriptToken(config);
  const app = createApp({
    auth,
    agentTokens,
    scriptToken,
    ...test,
    terminals: new FakeTerminalBackend(),
    machines,
  });
  const post = (headers: Record<string, string>, name = "box") =>
    app.request(`/api/machines/${name}/update`, { method: "POST", headers });
  const cookie = await sessionCookie(auth.secret, Date.now() + 60_000);
  const sameOrigin = { "sec-fetch-site": "same-origin", cookie };

  expect((await post({})).status).toBeGreaterThanOrEqual(401);
  expect(
    (
      await post({
        authorization: `Bearer ${readFileSync(scriptTokenPath(config), "utf8").trim()}`,
        "sec-fetch-site": "same-origin",
      })
    ).status,
  ).toBe(401);
  const agent = { authorization: `Bearer ${agentTokens.of("s1")}`, "content-type": "application/json" };
  // Agents on any machine find nothing here: this part of the API is closed to them, before the route's own refusal.
  expect((await post(agent)).status).toBe(404);
  vi.spyOn(test.agents, "get").mockReturnValue({ id: "s1" } as ReturnType<typeof test.agents.get>);
  expect((await post(agent)).status).toBe(404);
  expect((await post({ cookie, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await post(sameOrigin, "nowhere")).status).toBe(404);
  expect(() => readFileSync(out)).toThrow();
  expect((await post(sameOrigin)).status).toBe(202);
});
