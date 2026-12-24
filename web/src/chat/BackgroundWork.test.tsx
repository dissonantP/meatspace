import type { AgentSession } from "@meatspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { BackgroundWork } from "./BackgroundWork";

const shown = (...ids: string[]) => {
  const backgroundWork = ids.map((id) => ({ id, type: "shell", description: `run ${id}` }));
  return renderToStaticMarkup(<BackgroundWork spaceId="s" session={{ backgroundWork } as AgentSession} />);
};

test("a lone command shows as running, with a Stop button after its text", () => {
  const html = shown("a");
  expect(html).toContain('title="running"');
  expect(html.indexOf(">Stop</button>")).toBeGreaterThan(html.indexOf("Command: run a"));
});

test("several commands each show as running, with one Stop all button", () => {
  const html = shown("a", "b");
  expect(html.match(/title="running"/g)).toHaveLength(2);
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain(">Stop all</button>");
});
