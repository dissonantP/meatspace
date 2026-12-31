import type { FlowDefinition, FlowNode } from "@meatspace/shared";

/** A step's size as the editor draws it (server/src/flows/editor-look.css), and the least room between two. */
const WIDTH = 240;
const SMALL_WIDTH = 130;
const HEIGHT = 150;
const GAP = 20;
/** The room left after a step that had to be moved along. */
const MOVED_GAP = 40;

type Position = FlowNode["position"];
type Moved = Map<string, { from: Position; to: Position }>;

const widthOf = ({ type }: FlowNode) => (type === "start" || type === "end" ? SMALL_WIDTH : WIDTH);
/** Groups and what's in them are placed by their own rules, so they stay. */
const free = (node: FlowNode) => node.type !== "group" && !node.parentId;

/**
 * The flow as it's shown: steps that would cover each other are moved along to the right, keeping
 * their order. `restore` gives a save back the positions of those the user hasn't moved since, so
 * opening a workflow changes nothing in its file.
 */
export function spread(definition: FlowDefinition) {
  const moved: Moved = new Map();
  const placed: { x: number; y: number; width: number }[] = [];
  const at = new Map<string, Position>();
  for (const node of definition.nodes.filter(free).sort((a, b) => a.position.x - b.position.x)) {
    const width = widthOf(node);
    const to = { ...node.position };
    const covers = (p: (typeof placed)[number]) =>
      to.x < p.x + p.width + GAP && p.x < to.x + width + GAP && Math.abs(to.y - p.y) < HEIGHT;
    for (let hit = placed.find(covers); hit; hit = placed.find(covers)) to.x = hit.x + hit.width + MOVED_GAP;
    placed.push({ ...to, width });
    if (to.x === node.position.x) continue;
    moved.set(node.id, { from: node.position, to });
    at.set(node.id, to);
  }
  const nodes = definition.nodes.map((n) => ({ ...n, position: at.get(n.id) ?? n.position }));
  return { shown: { ...definition, nodes }, restore: (saved: unknown) => restore(saved, moved) };
}

function restore(saved: unknown, moved: Moved) {
  const flow = saved as FlowDefinition;
  if (!moved.size) return flow;
  const nodes = flow.nodes.map((node) => {
    const was = moved.get(node.id);
    const untouched =
      was &&
      Math.round(node.position.x) === Math.round(was.to.x) &&
      Math.round(node.position.y) === Math.round(was.to.y);
    return untouched ? { ...node, position: was.from } : node;
  });
  return { ...flow, nodes };
}
