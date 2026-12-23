import { describe, expect, it } from "vitest";
import { isQuiet, mayBeQuiet, QUIET_TOKEN, withoutQuietToken } from "./quiet";

describe("quiet replies", () => {
  it("are those that start with the token", () => {
    expect(isQuiet(`${QUIET_TOKEN} Same report.`)).toBe(true);
    expect(isQuiet(`Start with \`${QUIET_TOKEN}\` to hide a reply.`)).toBe(false);
    expect(isQuiet(`It's ${QUIET_TOKEN}`)).toBe(false);
    expect(isQuiet(`${QUIET_TOKEN} Shall I go on?`)).toBe(false);
  });
  it("may be while the token is still streaming in", () => {
    expect(mayBeQuiet("<noth")).toBe(true);
    expect(mayBeQuiet("<b>")).toBe(false);
  });
  it("never show the token, except quoted in code", () => {
    expect(withoutQuietToken(`${QUIET_TOKEN}\nSame report.`)).toBe("Same report.");
    expect(withoutQuietToken(`Done. ${QUIET_TOKEN}`)).toBe("Done. ");
    expect(withoutQuietToken("Done. <nothing-")).toBe("Done. ");
    expect(withoutQuietToken("<")).toBe("");
    expect(withoutQuietToken("a <")).toBe("a <");
    const quoted = `Use \`${QUIET_TOKEN}\`:\n\`\`\`\n${QUIET_TOKEN}\n\`\`\``;
    expect(withoutQuietToken(quoted)).toBe(quoted);
  });
});
