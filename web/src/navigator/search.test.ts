import { describe, expect, it } from "vitest";
import type { Space } from "../spaces/spaces";
import { matchSpaces } from "./search";

const space = (id: string, name: string, parent?: string): Space => ({
  id,
  name,
  state: "idle",
  newUpdates: false,
  agentCli: "claude",
  children: [],
  ...(parent && { parent }),
});
const all = [
  space("home", "Home"),
  space("a", "Apps", "home"),
  space("b", "Web app", "a"),
  space("c", "Mapping", "b"),
  space("d", "Docs", "home"),
];

describe("matchSpaces", () => {
  it("matches every space by name, ignoring case, earliest match first and then by name", () => {
    expect(matchSpaces(all, "AP").map((m) => m.space.name)).toEqual(["Apps", "Mapping", "Web app"]);
  });

  it("gives each match its path below Home, or Home for a top-level space", () => {
    const paths = Object.fromEntries(matchSpaces(all, "p").map((m) => [m.space.name, m.path]));
    expect(paths).toEqual({ Apps: "Home", "Web app": "Apps", Mapping: "Apps / Web app" });
    expect(matchSpaces(all, "home")[0]?.path).toBe("");
  });

  it("matches nothing for a blank query", () => {
    expect(matchSpaces(all, "  ")).toEqual([]);
  });
});
