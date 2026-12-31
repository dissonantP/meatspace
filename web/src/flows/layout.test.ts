import type { FlowDefinition, FlowNode } from "@meatspace/shared";
import { expect, test } from "vitest";
import { spread } from "./layout";

const node = (id: string, type: "start" | "prompt", x: number, y = 0) =>
  ({ id, type, position: { x, y }, data: type === "prompt" ? { prompt: id } : {} }) as FlowNode;
const flow = (...nodes: FlowNode[]): FlowDefinition => ({
  id: "f",
  name: "f",
  version: "1",
  nodes,
  connections: [],
});
const xs = (f: FlowDefinition) => f.nodes.map((n) => n.position.x);

test("steps that would cover each other are moved along, and the rest stay", () => {
  expect(xs(spread(flow(node("s", "start", 0), node("a", "prompt", 260), node("b", "prompt", 520))).shown)).toEqual([
    0, 260, 520,
  ]);
  expect(xs(spread(flow(node("a", "prompt", 0), node("b", "prompt", 100), node("c", "prompt", 200))).shown)).toEqual([
    0, 280, 560,
  ]);
  // Under each other, they're not in the way.
  expect(xs(spread(flow(node("a", "prompt", 0), node("b", "prompt", 0, 200))).shown)).toEqual([0, 0]);
});

test("a save keeps the file's positions of moved steps the user hasn't moved since", () => {
  const { shown, restore } = spread(flow(node("a", "prompt", 0), node("b", "prompt", 100), node("c", "prompt", 200)));
  const [a, b, c] = shown.nodes as [FlowNode, FlowNode, FlowNode];
  expect(xs(restore(shown))).toEqual([0, 100, 200]);
  expect(xs(restore(flow(a, b, { ...c, position: { x: 900, y: 0 } })))).toEqual([0, 100, 900]);
});
