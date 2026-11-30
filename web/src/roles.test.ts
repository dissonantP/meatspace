import { RoleId } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { ALWAYS_TOOLS, fromDraft, idFrom, toDraft } from "./roles";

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
