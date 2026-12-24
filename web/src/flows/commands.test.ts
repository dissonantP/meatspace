import { expect, test } from "vitest";
import { withWorkflows } from "./commands";

test("workflows follow the commands, marked, and a command with the same name wins", () => {
  const flow = (name: string) => ({ id: name, name, version: "v" });
  const all = withWorkflows([{ name: "review", description: "a skill" }], [flow("review"), flow("dinner")]);
  expect(all).toEqual([
    { name: "review", description: "a skill" },
    { name: "dinner", description: "", _meta: { workflow: true } },
  ]);
});
