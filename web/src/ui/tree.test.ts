import { describe, expect, it } from "vitest";
import { outline, type TreeNode, viewOfTree } from "./tree";

const node = (id: string, depth: number): TreeNode => ({ id, depth });
/** home { a { a1 { a11 } }, b }. */
const home = [node("home", 0), node("a", 1), node("a1", 2), node("a11", 3), node("b", 1)];

const shown = (chosen: Record<string, boolean> = {}, reveal: string[] = [], nodes = home) => [
  ...viewOfTree(nodes, chosen, reveal).shown,
];

describe("outline", () => {
  it("finds parents, branches and ancestors from the depths", () => {
    const tree = outline(home);
    expect(tree.parents.get("b")).toBe("home");
    expect([...tree.branches]).toEqual(["home", "a", "a1"]);
    expect(tree.ancestors("a11")).toEqual(["home", "a", "a1"]);
    expect(tree.onlyTop).toBe("home");
  });
});

describe("viewOfTree", () => {
  it("opens only the one top node", () => {
    expect(shown()).toEqual(["home", "a", "b"]);
  });

  it("leaves several top nodes closed", () => {
    expect(shown({}, [], [node("x", 0), node("x1", 1), node("y", 0)])).toEqual(["x", "y"]);
  });

  it("opens what holds a revealed node, not the node itself", () => {
    expect(shown({}, ["a1"])).toEqual(["home", "a", "a1", "b"]);
  });

  it("goes by what was opened and closed", () => {
    expect(shown({ a: true })).toEqual(["home", "a", "a1", "b"]);
    expect(shown({ home: false })).toEqual(["home"]);
  });

  it("keeps a node opened inside a closed one out of sight", () => {
    expect(shown({ a1: true })).toEqual(["home", "a", "b"]);
  });

  it("says nothing of open for a leaf", () => {
    expect(viewOfTree(home, {}, []).open("b")).toBeUndefined();
  });
});
