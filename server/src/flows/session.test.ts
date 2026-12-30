import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { AgentManager } from "../agents/manager";
import { sessionContext } from "../chain/context";
import { RoleStore } from "../roles/store";
import { fetchWorkflow } from "./context";
import { runnableWorkflow } from "./run";
import { FlowStore, FlowUnreviewedError } from "./store";

test("a workflow an agent saved reaches no session on another machine, by any way, nor a description", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-flows-"));
  const flows = new FlowStore(dir);
  const roles = new RoleStore(join(dir, "agents"), dir);
  flows.create("mine");
  flows.change("mine", flows.get("mine").version, { description: "MINE-ABOUT" });
  flows.create("theirs", undefined, { byAgent: true });
  let followed: { id: string; reminded?: boolean } | undefined = { id: "theirs" };
  let told: string | undefined;
  const agents = {
    get: (id: string) => ({ id, host: id === "far" ? "box" : "local", cli: "codex" }),
    commands: () => [],
    workflowFollowed: () => ({ get: () => followed, set: (next: typeof followed) => (followed = next) }),
    workflowsTold: () => ({ get: () => told, set: (next: string | undefined) => (told = next) }),
  } as unknown as AgentManager;
  const context = sessionContext({ agents, roles, flows });

  const news = context.prompt("far", "/theirs now") ?? "";
  expect(news).toContain("- mine");
  expect(news).not.toMatch(/theirs|MINE-ABOUT|# Workflow/);
  followed = { id: "theirs" };
  expect(context.compacted("far")).not.toContain("theirs");
  const seen = context.seenBy("far", flows);
  expect(() => fetchWorkflow(seen, roles, "theirs", context.followed("far"))).toThrow(FlowUnreviewedError);
  expect(fetchWorkflow(seen, roles, "mine", context.followed("far"))).not.toContain("MINE-ABOUT");
  expect(() => runnableWorkflow(flows, roles, () => ({ remote: true, near: () => false }))("theirs", "space")).toThrow(
    FlowUnreviewedError,
  );

  // Here they're all given.
  told = undefined;
  expect(context.prompt("near", "/theirs now")).toMatch(/- theirs[\s\S]*# Workflow: theirs/);
});
