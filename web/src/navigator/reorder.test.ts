import { expect, test } from "vitest";
import { type Space, viewOf } from "../spaces/spaces";
import { edgeAt, placeBeside, stepped } from "./reorder";

const space = (id: string, parent: string | undefined, children: string[] = [], host?: string) =>
  ({ id, name: id, parent, children, ...(host && { host }) }) as unknown as Space;

// home: a (a1), b, far (on another machine, holding x on this one), c; y is at the root.
const data = viewOf(
  [
    space("home", undefined, ["a", "b", "far", "c"]),
    space("a", "home", ["a1"]),
    space("a1", "a"),
    space("b", "home"),
    space("far", "home", ["x"], "other"),
    space("x", "far"),
    space("c", "home"),
    space("y", undefined),
  ],
  undefined,
  async () => {},
  false,
);
const get = (id: string) => data.space(id) as Space;
const beside = (moving: string, to: string, edge: "before" | "after", first?: string) => {
  const place = placeBeside(data, get(moving), get(to), edge, first ? get(first) : undefined);
  return place && [place.parent, place.index];
};

test("a row's top and bottom quarters are the gaps beside it", () => {
  const box = { top: 100, height: 40 };
  expect([edgeAt(box, 105), edgeAt(box, 120), edgeAt(box, 135)]).toEqual(["before", undefined, "after"]);
});

test("a gap is a place among the siblings there, counted without the space that moves", () => {
  expect(beside("c", "a", "before")).toEqual(["home", 0]);
  expect(beside("a", "c", "after")).toEqual(["home", 3]);
  expect(beside("a1", "b", "before")).toEqual(["home", 1]);
  expect(beside("b", "a", "after", "a1")).toEqual(["a", 0]);
  expect(beside("b", "y", "after")).toEqual([null, 1]);
});

test("no gap beside itself, Home, inside itself, on another machine or under a parent out of view", () => {
  expect(beside("a", "a", "before")).toBeUndefined();
  expect(beside("a", "home", "after")).toBeUndefined();
  expect(beside("a", "a1", "before")).toBeUndefined();
  expect(beside("a", "far", "before")).toBeUndefined();
  expect(beside("a", "x", "before")).toBeNull();
});

test("a gap under a parent out of view takes no drop at all", () => {
  const apart = viewOf(
    [
      space("home", undefined, ["far", "far2"]),
      space("far", "home", ["x"], "other"),
      space("x", "far"),
      space("far2", "home", ["z"], "other"),
      space("z", "far2"),
    ],
    undefined,
    async () => {},
    false,
  );
  expect(placeBeside(apart, apart.space("z") as Space, apart.space("x") as Space, "before")).toBeNull();
});

const all = () => true;

test("a step goes past the sibling shown that way, over ones on another machine", () => {
  expect(stepped(data, get("c"), -1, all)).toEqual({ parent: "home", index: 1 });
  expect(stepped(data, get("b"), 1, all)).toEqual({ parent: "home", index: 3 });
  expect(stepped(data, get("a"), -1, all)).toBeUndefined();
  expect(stepped(data, get("home"), 1, all)).toBeUndefined();
  // One a filter hides is stepped over.
  expect(stepped(data, get("c"), -1, (id) => id !== "b")).toEqual({ parent: "home", index: 0 });
});
