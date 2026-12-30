import type { Need } from "@meatspace/shared";
import { expect, test } from "vitest";
import { newNeeds } from "./popups";

const need = (id: string, version = "1"): Need => ({
  kind: "setup",
  id,
  version,
  title: id,
  detail: "",
  short: "",
  actions: [{ do: "dismiss", label: "Leave it" }],
});

test("each thing pops up once, and again when it's news again", () => {
  const first = newNeeds({}, [need("a")], 0);
  expect(first.fresh.map((n) => n.id)).toEqual(["a"]);
  expect(newNeeds(first.popped, [need("a")], 1000).fresh).toEqual([]);
  expect(newNeeds(first.popped, [need("a", "2")], 1000).fresh).toHaveLength(1);
});

test("one that left for a moment stays known, for a day", () => {
  const { popped } = newNeeds({}, [need("a")], 0);
  const without = newNeeds(popped, [], 1000).popped;
  expect(newNeeds(without, [need("a")], 2000).fresh).toEqual([]);
  expect(newNeeds(without, [need("a")], 25 * 3600_000).fresh).toHaveLength(1);
});
