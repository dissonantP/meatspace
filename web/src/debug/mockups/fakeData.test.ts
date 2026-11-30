import { describe, expect, it } from "vitest";
import { agentById, allNodes, findNode, groupOf, nodeOfAgent } from "./fakeData";

describe("fake world queries", () => {
  it("walk the tree once, leaves included", () => {
    const ids = allNodes().map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("log-reader");
  });
  it("find nodes, agents and groups", () => {
    expect(findNode("lessons")?.name).toBe("Daily lessons");
    expect(agentById("log")?.manager).toBe("pe");
    expect(nodeOfAgent("ms-b1")?.id).toBe("meatspace");
    expect(groupOf("lessons")?.id).toBe("initiatives");
  });
});
