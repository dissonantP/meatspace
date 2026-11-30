import { expect, test } from "vitest";
import { matchCommands, slashQuery } from "./slash";

const commands = ["security-review", "review", "plan", "Revert"].map((name) => ({ name, description: "" }));

test("the query is the word after a leading slash, until a space follows it", () => {
  expect(slashQuery("/")).toBe("");
  expect(slashQuery("/rev")).toBe("rev");
  expect(slashQuery("/review ")).toBeUndefined();
  expect(slashQuery(" /rev")).toBeUndefined();
  expect(slashQuery("rev")).toBeUndefined();
});

test("commands containing the query match, those starting with it first", () => {
  expect(matchCommands(commands, "rev").map((c) => c.name)).toEqual(["review", "Revert", "security-review"]);
  expect(matchCommands(commands, "").map((c) => c.name)).toEqual(["security-review", "review", "plan", "Revert"]);
  expect(matchCommands(commands, "zzz")).toEqual([]);
});
