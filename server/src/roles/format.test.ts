import { describe, expect, test } from "vitest";
import { FrontmatterError } from "../frontmatter";
import { parseRole, serializeRole } from "./format";

const claudeStyle = `---
# A reviewer for builders' changes.
name: reviewer
description: Reviews code
tools: Read, Grep, Glob # read-only
model: sonnet
color: blue
---

You review code.

Be brief.
`;

describe("role format", () => {
  test("reads Claude Code's subagent format, with tools as a comma-separated string", () => {
    expect(parseRole(claudeStyle).fields).toEqual({
      name: "reviewer",
      description: "Reviews code",
      tools: ["Read", "Grep", "Glob"],
      model: "sonnet",
      prompt: "You review code.\n\nBe brief.",
    });
  });

  test("reads and writes the starting mode as Claude Code's permissionMode", () => {
    const parsed = parseRole(claudeStyle);
    const text = serializeRole({ ...parsed.fields, permissionMode: "plan" }, parsed);
    expect(text).toContain("permissionMode: plan");
    expect(parseRole(text).fields.permissionMode).toBe("plan");
  });

  test("reads tools as a YAML list too", () => {
    expect(parseRole("---\nname: x\ntools:\n  - Read\n  - Bash\n---\nhi\n").fields.tools).toEqual(["Read", "Bash"]);
  });

  test("round-trips unchanged, keeping comments, order and unknown fields", () => {
    const parsed = parseRole(claudeStyle);
    expect(serializeRole(parsed.fields, parsed)).toBe(claudeStyle);
  });

  test("an edit changes only its field, keeping comments and the tools form", () => {
    const parsed = parseRole(claudeStyle);
    const text = serializeRole({ ...parsed.fields, model: "opus", tools: ["Read"], prompt: "New." }, parsed);
    expect(text).toBe(
      claudeStyle
        .replace("model: sonnet", "model: opus")
        .replace("tools: Read, Grep, Glob # read-only", "tools: Read # read-only")
        .replace("You review code.\n\nBe brief.", "New."),
    );
    expect(parseRole(text).fields.tools).toEqual(["Read"]);
  });

  test("clearing optional fields removes them", () => {
    const parsed = parseRole(claudeStyle);
    const text = serializeRole({ ...parsed.fields, model: undefined, tools: undefined, description: "" }, parsed);
    expect(text).not.toMatch(/model:|tools:|description:/);
    expect(text).toContain("color: blue");
    expect(text).toContain("# A reviewer");
  });

  test("writes a new file", () => {
    const fields = { name: "n", description: "d", tools: ["Read", "Bash"], prompt: "p" };
    const text = serializeRole(fields);
    expect(text).toBe("---\nname: n\ndescription: d\ntools: Read, Bash\n---\n\np\n");
    expect(parseRole(text).fields).toEqual(fields);
  });

  test.each([
    ["no frontmatter", "just text"],
    ["frontmatter later in the file", "text\n---\nname: x\n---\n"],
    ["broken YAML", "---\nname: [x\n---\n"],
    ["a list as frontmatter", "---\n- a\n---\n"],
    ["no name", "---\ndescription: d\n---\n"],
    ["a non-string model", "---\nname: x\nmodel: 3\n---\n"],
  ])("rejects %s", (_, text) => {
    expect(() => parseRole(text)).toThrow(FrontmatterError);
  });
});
