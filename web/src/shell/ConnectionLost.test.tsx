import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { clock } from "../ui/time";
import { ConnectionLost } from "./ConnectionLost";

test("a restart that waits links the spaces it waits for, and says when it goes ahead anyway", () => {
  const until = Date.UTC(2026, 0, 1, 12, 30);
  const html = renderToStaticMarkup(
    <ConnectionLost
      notice={{ until, working: [{ spaceId: "a1", name: "Garden" }, { name: "turns" }] }}
      routeTo={(space) => ({ view: "space", space })}
    />,
  );
  expect(html).toContain(clock(new Date(until)));
  expect(html).toMatch(/<a href="\/s\/a1"[^>]*>Garden<\/a>, turns/);
  expect(html).toContain('role="status"');
});
