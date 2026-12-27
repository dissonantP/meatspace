import { type AgentCliStatus, DEFAULT_HOST, HOME_SPACE_ID } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import type { HostWork } from "../hosts/work";
import type { TerminalBackend } from "../terminals/backend";
import { AgentLogins } from "./logins";
import type { AgentManager } from "./manager";

const ready = [
  { id: "claude", status: "ready" },
  { id: "codex", status: "ready" },
] as AgentCliStatus[];

function setup() {
  const spawn = vi.fn(async (_: object) => ({ id: "t" }));
  const loginRestored = vi.fn();
  const logins = new AgentLogins({
    terminals: { spawn, get: async () => ({}) } as unknown as TerminalBackend,
    agents: {
      loginRestored,
      workOn: (host: string) => ({ login: () => ({ host }) }) as unknown as HostWork,
    } as unknown as AgentManager,
    detect: async () => ready,
    borrows: (host) => host === "devbox",
  });
  return { logins, spawn, loginRestored };
}

test("Claude's login for a machine on this one's account opens here; Codex's opens there", async () => {
  const { logins, spawn } = setup();
  await logins.open("claude", "s1", "devbox");
  expect(spawn).toHaveBeenLastCalledWith({ spaceId: HOME_SPACE_ID, host: DEFAULT_HOST });
  await logins.open("codex", "s1", "devbox");
  expect(spawn).toHaveBeenLastCalledWith({ spaceId: "s1", host: "devbox" });
  await logins.open("claude", "s1", "other");
  expect(spawn).toHaveBeenLastCalledWith({ spaceId: "s1", host: "other" });
});

test("a periodic check doesn't take Claude there for logged in", async () => {
  const { logins, loginRestored } = setup();
  await logins.check("devbox", { periodic: true });
  expect(loginRestored).not.toHaveBeenCalled();
  await logins.check("devbox");
  expect(loginRestored).toHaveBeenCalledWith("devbox", "claude");
  await logins.check("other", { periodic: true });
  expect(loginRestored).toHaveBeenLastCalledWith("other", "claude");
});
