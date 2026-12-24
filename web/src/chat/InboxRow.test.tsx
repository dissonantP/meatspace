import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { InboxRow } from "./InboxRow";

test("a row doesn't say the sender again as its first line", () => {
  const html = renderToStaticMarkup(
    <InboxRow kind="workflow" name="Workflow: dinner" text={"# Workflow: dinner\n\nCook it."} />,
  );
  expect(html.match(/Workflow: dinner/g)).toHaveLength(1);
});
