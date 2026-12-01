import { describe, expect, it } from "vitest";
import { keepCheckboxes, keepWikiLinks, splitFrontmatter } from "./docText";

describe("doc text", () => {
  it("splits off frontmatter, keeping it exactly", () => {
    expect(splitFrontmatter("---\ntitle: x\n---\n# Body")).toEqual({ front: "---\ntitle: x\n---\n", body: "# Body" });
    expect(splitFrontmatter("# Body\n---\n")).toEqual({ front: "", body: "# Body\n---\n" });
  });
  it("puts back the wiki links the editor escaped", () => {
    expect(keepWikiLinks("See \\[\\[SPEC]] and \\[\\[my\\_page|a \\*b\\*]].")).toBe(
      "See [[SPEC]] and [[my_page|a *b*]].",
    );
    expect(keepWikiLinks("a \\[b] and \\[\\[\n]]")).toBe("a \\[b] and \\[\\[\n]]");
  });
  it("puts back the checkboxes in table cells the editor escaped", () => {
    expect(keepCheckboxes("| \\[ ] | \\[x] | \\[b] |")).toBe("| [ ] | [x] | \\[b] |");
  });
});
