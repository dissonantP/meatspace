import { QUIET_TOKEN } from "@meatspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { isMessage, Message, unhidden } from "./Chat";
import { ToolGroup } from "./ToolGroup";

test("a row of steps is marked only when it holds a muted reply", () => {
  const row = (muted: boolean) =>
    renderToStaticMarkup(
      <ToolGroup count={1} muted={muted}>
        step
      </ToolGroup>,
    );
  expect(row(true)).toContain('aria-label="Has muted messages"');
  expect(row(false)).not.toContain("muted messages");
});

test("a flagged reply with nothing but the token says so instead of being blank", () => {
  const shown = (text: string) => renderToStaticMarkup(<Message by="agent" text={text} />);
  expect(shown(`${QUIET_TOKEN}\n`)).toContain("Muted reply with no text");
  expect(shown(`${QUIET_TOKEN} Same report.`)).not.toContain("Muted reply");
  expect(shown("<noth")).not.toContain("Muted reply");
});

test("a muted reply with nothing but the token still counts as a step", () => {
  const content = [{ type: "text" as const, text: QUIET_TOKEN }];
  expect(isMessage({ kind: "message", role: "agent", content, quiet: true })).toBe(true);
});

test("a space that needs you shows what a muted reply said, but a bare token stays muted", () => {
  const quiet = (text: string): any => ({
    at: "0",
    message: { kind: "message", role: "agent", content: [{ type: "text", text }], quiet: true },
  });
  expect(unhidden(quiet(`${QUIET_TOKEN} Same report.`)).message?.quiet).toBe(false);
  expect(unhidden(quiet(QUIET_TOKEN)).message?.quiet).toBe(true);
});
