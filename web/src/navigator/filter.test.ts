import { describe, expect, it } from "vitest";
import { type Spaces, spacesFrom } from "../spaces/spaces";
import { shownBy } from "./filter";

const node = (id: string, children: any[] = [], extra: any = {}): any => ({
  id,
  name: id,
  state: "idle",
  newUpdates: false,
  settings: {},
  children,
  ...extra,
});
const tagged = (...tags: string[]) => ({ settings: { tags } });

function view(home: any): Spaces {
  const spaces = spacesFrom(home);
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const space = (id?: string) => (id ? byId.get(id) : undefined);
  return {
    spaces,
    space,
    ancestorsOf: (s: { parent?: string }) => {
      const up = [];
      for (let p = space(s.parent); p; p = space(p.parent)) up.unshift(p);
      return up;
    },
  } as unknown as Spaces;
}

describe("shownBy", () => {
  const home = node("home", [
    node("a", [node("a1", [], { newUpdates: true, ...tagged("x") }), node("a2", [], tagged("x"))]),
    node("b", [node("b1")]),
  ]);

  it("keeps spaces with activity and their ancestors, not their siblings", () => {
    expect([...shownBy(view(home), { activity: true, tags: [] })].sort()).toEqual(["a", "a1", "home"]);
  });
  it("keeps spaces with needs-you set and their ancestors", () => {
    const h = node("home", [node("a", [node("a1", [], { settings: { needsYou: true } })]), node("b")]);
    expect([...shownBy(view(h), { activity: true, tags: [] })].sort()).toEqual(["a", "a1", "home"]);
  });
  it("keeps tagged spaces and their ancestors", () => {
    expect([...shownBy(view(home), { activity: false, tags: ["x"] })].sort()).toEqual(["a", "a1", "a2", "home"]);
  });
  it("combines the two", () => {
    expect([...shownBy(view(home), { activity: true, tags: ["x"] })].sort()).toEqual(["a", "a1", "home"]);
  });
});
