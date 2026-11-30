import { describe, expect, test } from "vitest";
import { parseDocument } from "yaml";
import { FrontmatterError, parseFrontmatter } from "./frontmatter";

describe("parseFrontmatter", () => {
  test("accepts an unquoted value with ': ' like Claude Code, and saves it quoted", () => {
    const { doc, data, body } = parseFrontmatter(
      "---\nname: autodev\ndescription: Autonomous dev: the Assistant role. Use when: x\n---\nBody\n",
    );
    expect(data).toEqual({ name: "autodev", description: "Autonomous dev: the Assistant role. Use when: x" });
    expect(body).toBe("Body\n");
    expect(parseDocument(String(doc)).errors).toEqual([]);
    expect(parseDocument(String(doc)).toJS()).toEqual(data);
  });

  test("still rejects frontmatter that stays invalid", () => {
    expect(() => parseFrontmatter("---\nname: a\n  bad: [\n---\n")).toThrow(FrontmatterError);
  });
});
