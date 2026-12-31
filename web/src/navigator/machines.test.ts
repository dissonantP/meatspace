import { expect, test } from "vitest";
import { type Space, viewOf } from "../spaces/spaces";
import { machinesOf, shownParent, shownUnder } from "./machines";

const space = (id: string, parent: string | undefined, children: string[] = [], host?: string) =>
  ({ id, name: id, parent, children, ...(host && { host }) }) as unknown as Space;

test("Home is Meatspace's machine's row, with all of that part under it, also what's under a parent elsewhere", () => {
  // Home's agent runs elsewhere here: its row is still this machine's.
  const data = viewOf(
    [
      space("home", undefined, ["far", "a"], "other"),
      space("far", "home", ["x"], "other"),
      space("x", "far"),
      space("a", "home"),
    ],
    undefined,
    async () => {},
    false,
  );
  const get = (id: string) => data.space(id) as Space;
  expect(shownUnder(data, get("home")).map((s) => s.id)).toEqual(["a", "x"]);
  expect(shownParent(data, get("x"))?.id).toBe("home");
  expect(machinesOf(data).map((m) => [m.host, m.roots.map((s) => s.id)])).toEqual([
    ["local", ["home"]],
    ["other", ["far"]],
  ]);
});
