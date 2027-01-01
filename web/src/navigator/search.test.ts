import type { LinkInfo } from "@meatspace/shared";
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
    expect(matchSpaces(all, "AP").map((m) => m.name)).toEqual(["Apps", "Mapping", "Web app"]);
  });

  it("gives each match its path below Home, or Home for a top-level space", () => {
    const paths = Object.fromEntries(matchSpaces(all, "p").map((m) => [m.name, m.path]));
    expect(paths).toEqual({ Apps: "Home", "Web app": "Apps", Mapping: "Apps / Web app" });
    expect(matchSpaces(all, "home")[0]?.path).toBe("");
  });

  it("matches nothing for a blank query", () => {
    expect(matchSpaces(all, "  ")).toEqual([]);
  });
});

describe("matchSpaces over links", () => {
  const link = (id: string, over: Partial<LinkInfo> = {}) =>
    ({
      id,
      name: id,
      peer: "same",
      reachable: true,
      operate: false,
      spaces: [
        { id: "home", name: "Home", state: "idle", unread: false },
        { id: "life", name: "Life", parentId: "home", state: "idle", unread: false },
        { id: "diary", name: "Life diary", parentId: "life", state: "idle", unread: false },
      ],
      ...over,
    }) as LinkInfo;

  it("finds a linked space, its path led by the link's name, beside one of this Meatspace's of the same name", () => {
    const found = matchSpaces([...all, space("l", "Life", "home")], "life", [link("server")]);
    expect(found.map((m) => [m.key, m.path])).toEqual([
      ["l", "Home"],
      ["server~life", "server"],
      ["server~diary", "server / Life"],
    ]);
  });

  it("comes up once over two links to one Meatspace, over the one that does more with it", () => {
    const found = matchSpaces([], "diary", [link("a"), link("b", { operate: true })]);
    expect(found.map((m) => m.key)).toEqual(["b~diary"]);
    const off = link("a", { operate: true, reachable: false });
    expect(matchSpaces([], "diary", [off, link("b")]).map((m) => m.key)).toEqual(["b~diary"]);
    expect(matchSpaces([], "diary", [link("a"), link("b", { peer: "other" })])).toHaveLength(2);
  });
});
