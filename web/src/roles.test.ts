import { RoleId } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { ALWAYS_TOOLS, fromDraft, groupState, idFrom, TOOL_GROUPS, toDraft } from "./roles";

describe("idFrom", () => {
  it("makes a valid role id from a name", () => {
    for (const [name, id] of <[string, string][]>[
      ["Builder", "builder"],
      ["  Eng Lead (web) ", "eng-lead-web"],
      ["QA/2", "qa-2"],
    ]) {
      expect(idFrom(name)).toBe(id);
      expect(RoleId.safeParse(idFrom(name)).success).toBe(true);
    }
  });
});

describe("groupState", () => {
  const state = (label: string, tools: string[]) =>
    groupState(TOOL_GROUPS.find((g) => g.label === label) as (typeof TOOL_GROUPS)[number], tools);

  it("ticks a group on the tool the rest go with, or either name of one", () => {
    expect(state("Run commands", ["Bash"])).toEqual({ picked: ["Bash"], whole: true, partly: undefined });
    expect(state("Start sub-agents", ["Task"]).whole).toBe(true);
  });

  it("says what a partly on group has", () => {
    expect(state("Read and search", ["Read", "Glob"]).partly).toBe("Only Read and Glob");
    expect(state("Run commands", ["KillShell"]).partly).toBe("Only KillShell");
    expect(state("Message other agents", ["mcp__meatspace__report"]).partly).toBe("Only report");
    expect(state("Edit files", [])).toEqual({ picked: [], whole: false, partly: undefined });
  });
});

describe("role drafts", () => {
  it("round-trip a role, leaving unset fields out", () => {
    const role = {
      id: "r",
      version: "v",
      name: "R",
      description: "",
      prompt: "p",
      permissionMode: "plan",
      tools: ["Read"],
    };
    expect(fromDraft(toDraft(role))).toEqual({
      name: "R",
      description: "",
      prompt: "p",
      permissionMode: "plan",
      tools: ["Read", ...ALWAYS_TOOLS],
    });
    expect(fromDraft({ ...toDraft(role), tools: null, permissionMode: "" })).toEqual({
      name: "R",
      description: "",
      prompt: "p",
    });
  });
});
