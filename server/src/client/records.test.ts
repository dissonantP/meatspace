import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { clientRecords } from "../machines/testing";
import { recordsHere } from "./records";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "client-records-")));
const ID = "0b8f7c9e-1d2a-4f3b-8c4d-5e6f7a8b9c0d";
const lines = (...entries: object[]) => entries.map((e) => `${JSON.stringify(e)}\n`).join("");
const notice = (tag: string, id: string, status = "completed") => ({
  message: { content: `<task-notification><${tag}>${id}</${tag}><status>${status}</status></task-notification>` },
});

/** A machine that allows one folder, with a Claude session started in `cwd` (there by default). */
function machine(cwd?: string) {
  const [folder, home] = [temp(), temp()];
  const projectsDir = join(home, "projects");
  const project = join(projectsDir, "-p");
  const write = (...more: object[]) => {
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${ID}.jsonl`), lines({ type: "summary" }, { cwd: cwd ?? folder }, ...more));
  };
  const records = clientRecords(recordsHere({ folders: () => [folder], projectsDir, codexHome: home, dir: home }));
  return { records, write, project, folder };
}

test("it says which of the tasks asked about ended, and nothing of others", async () => {
  const { records, write } = machine();
  expect(await records.endedTasks(ID, ["a"])).toEqual({ ended: [], notified: [] });
  write(notice("tool-use-id", "a"), notice("task-id", "b", "killed"), notice("task-id", "c"));
  expect(await records.endedTasks(ID, ["a", "b", "x"])).toEqual({ ended: ["a"], notified: ["b"] });
});

test("the subagents that run there, also once the session's folder is gone", async () => {
  const { records, write, project, folder } = machine();
  write();
  mkdirSync(join(project, ID, "subagents"), { recursive: true });
  writeFileSync(join(project, ID, "subagents", "agent-1.jsonl"), "{}\n");
  writeFileSync(join(project, ID, "subagents", "agent-1.meta.json"), JSON.stringify({ description: "Review" }));
  rmSync(folder, { recursive: true });
  expect((await records.sessionWork(ID)).subagents).toEqual([{ id: "1", description: "Review", status: "running" }]);
  expect(await records.finishedAgents(ID, "../x")).toEqual([]);
});

test("a session whose first message is very long", async () => {
  const { records, project, folder } = machine();
  mkdirSync(project, { recursive: true });
  const first = { message: { content: "x".repeat(1024 * 1024) }, cwd: folder };
  writeFileSync(join(project, `${ID}.jsonl`), lines(first, notice("tool-use-id", "a")));
  expect((await records.endedTasks(ID, ["a"])).ended).toEqual(["a"]);
});

test("nothing about a session started outside the allowed folders, and no path for a session", async () => {
  const { records, write } = machine("/elsewhere");
  write(notice("tool-use-id", "a"));
  expect(await records.endedTasks(ID, ["a"])).toEqual({ ended: [], notified: [] });
  await expect(records.sessionWork("../../x")).rejects.toThrow("arguments");
});
