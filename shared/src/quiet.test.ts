import { describe, expect, it } from "vitest";
import {
  isQuiet,
  markerOf,
  mayBeQuiet,
  NEEDS_NOTHING_TOKEN,
  NEEDS_YOU_TOKEN,
  plainReply,
  QUIET_TOKEN,
  withoutMarkers,
} from "./quiet";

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
    expect(withoutMarkers(`${QUIET_TOKEN}\nSame report.`)).toBe("Same report.");
    expect(withoutMarkers(`Done. ${QUIET_TOKEN}`)).toBe("Done. ");
    expect(withoutMarkers("Done. <nothing-")).toBe("Done. ");
    expect(withoutMarkers("<")).toBe("");
    expect(withoutMarkers("a <")).toBe("a <");
    const quoted = `Use \`${QUIET_TOKEN}\`:\n\`\`\`\n${QUIET_TOKEN}\n\`\`\``;
    expect(withoutMarkers(quoted)).toBe(quoted);
  });
});

describe("needs-you markers", () => {
  it("count only at a reply's very end, outside code and quotes", () => {
    expect(markerOf(`Run it.\n\n${NEEDS_YOU_TOKEN}\n`)).toBe("you");
    expect(markerOf(`Done. ${NEEDS_NOTHING_TOKEN}`)).toBe("nothing");
    expect(markerOf("<div>Pick one.\n<needs-you /></div>\n")).toBe("you");
    expect(markerOf(`${NEEDS_YOU_TOKEN} is what I end with.`)).toBeUndefined();
    expect(markerOf(`Like this:\n\n\`${NEEDS_YOU_TOKEN}\``)).toBeUndefined();
    expect(markerOf(`Like this:\n\`\`\`\n${NEEDS_YOU_TOKEN}\n\`\`\``)).toBeUndefined();
    expect(markerOf(`\`\`\`\n${NEEDS_YOU_TOKEN}`)).toBeUndefined();
    expect(markerOf(`It said:\n> Do it. ${NEEDS_YOU_TOKEN}`)).toBeUndefined();
    expect(markerOf("Done.")).toBeUndefined();
  });

  it("never show, also half streamed in", () => {
    for (const token of [NEEDS_YOU_TOKEN, NEEDS_NOTHING_TOKEN]) {
      for (let i = 2; i <= token.length; i++)
        expect(withoutMarkers(`Done.\n${token.slice(0, i)}`).trim()).toBe("Done.");
      expect(plainReply(`<b>Done.</b>\n\n${token}`)).toBe("Done.");
    }
  });

  it("saying the user is needed shows a flagged reply; saying they aren't leaves it flagged", () => {
    expect(isQuiet(`${QUIET_TOKEN} Run it. ${NEEDS_YOU_TOKEN}`)).toBe(false);
    expect(isQuiet(`${QUIET_TOKEN} Same report.\n${NEEDS_NOTHING_TOKEN}`)).toBe(true);
    expect(isQuiet(`${QUIET_TOKEN} Shall I?\n${NEEDS_NOTHING_TOKEN}`)).toBe(false);
  });
});
