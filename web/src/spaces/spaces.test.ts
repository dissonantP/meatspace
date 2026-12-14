import type { SpaceTree } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { matchSpace, spacesFrom } from "./spaces";

const node = (id: string, children: SpaceTree[] = [], state: SpaceTree["state"] = "idle"): SpaceTree => ({
  id,
  name: id.toUpperCase(),
  settings: {},
  state,
  newUpdates: false,
  children,
});

describe("spaces from the space tree", () => {
  it("carry the host of a space whose host is offline", () => {
    const home = node("home", [{ ...node("a"), offlineHost: "debian" }]);
    expect(spacesFrom(home)[1]).toMatchObject({ id: "a", offlineHost: "debian" });
    expect(spacesFrom(home)[0]).not.toHaveProperty("offlineHost");
  });

  it("show a space's own color only, not its ancestors'", () => {
    const colored = (n: SpaceTree, color: "red" | "blue"): SpaceTree => ({ ...n, settings: { color } });
    const home = node("home", [colored(node("a", [node("b", [colored(node("d"), "blue")]), node("c")]), "red")]);
    const shown = Object.fromEntries(spacesFrom(home).map((s) => [s.id, s.color]));
    expect(shown).toEqual({ home: undefined, a: "red", b: undefined, d: "blue", c: undefined });
  });

  it("list Home first, then every space in tree order with its parent, children and state", () => {
    const home = node("home", [node("a", [node("b", [], "working")]), node("c")]);
    expect(spacesFrom(home)).toEqual([
      {
        id: "home",
        name: "HOME",
        state: "idle",
        newUpdates: false,
        agentCli: "claude",
        children: ["a", "c"],
      },
      {
        id: "a",
        name: "A",
        state: "idle",
        newUpdates: false,
        agentCli: "claude",
        parent: "home",
        children: ["b"],
      },
      {
        id: "b",
        name: "B",
        state: "working",
        newUpdates: false,
        agentCli: "claude",
        parent: "a",
        children: [],
      },
      {
        id: "c",
        name: "C",
        state: "idle",
        newUpdates: false,
        agentCli: "claude",
        parent: "home",
        children: [],
      },
    ]);
  });

  it("show an idle space that waits on background work as waiting", () => {
    const home = node("home", [{ ...node("mon"), backgroundTasks: 1 }, node("quiet")]);
    expect(spacesFrom(home).map((s) => [s.id, s.state])).toEqual([
      ["home", "idle"],
      ["mon", "waiting"],
      ["quiet", "idle"],
    ]);
  });

  it("say why a space is in What's new, and show an idle one with updates as new updates", () => {
    const home = node("home", [
      { ...node("new"), newUpdates: true },
      { ...node("busy", [], "working"), newUpdates: true },
      { ...node("stuck", [], "blocked"), newUpdates: true },
      node("down", [], "crashed"),
      node("quiet"),
    ]);
    const [, ...below] = spacesFrom(home);
    expect(below.map((s) => [s.id, s.state, s.reason])).toEqual([
      ["new", "new", "new_updates"],
      ["busy", "working", "new_updates"],
      ["stuck", "blocked", "blocked"],
      ["down", "crashed", "crashed"],
      ["quiet", "idle", undefined],
    ]);
  });
});

describe("matching a link's space key", () => {
  const ids = ["09350dff-aaaa", "09351111-bbbb", "5e504abb-cccc"];
  it("takes a full id or a unique prefix", () => {
    expect(matchSpace(ids, "09350dff-aaaa")).toEqual({ found: "one", id: "09350dff-aaaa" });
    expect(matchSpace(ids, "5e504abb")).toEqual({ found: "one", id: "5e504abb-cccc" });
  });
  it("reports a shared prefix as several, and an unknown or empty key as none", () => {
    expect(matchSpace(ids, "0935")).toEqual({ found: "several" });
    expect(matchSpace(ids, "ffff")).toEqual({ found: "none" });
    expect(matchSpace(ids, "")).toEqual({ found: "none" });
  });
  it("prefers an exact id over longer ids that extend it", () => {
    expect(matchSpace(["ab", "abc"], "ab")).toEqual({ found: "one", id: "ab" });
  });
});
