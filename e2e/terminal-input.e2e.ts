import { expect, test } from "@playwright/test";

// Text that comes with no key press (an emoji picker, dictation) reaches the terminal after a click in it. The
// terminal is stood in for in the browser, so this needs no herdr-core.

test("after a click in a terminal, text inserted with no key press reaches it", async ({ page, hasTouch }) => {
  const made = await page.request.post("/api/spaces", { data: { name: `Typing ${Date.now().toString(36)}` } });
  const { id } = (await made.json()) as { id: string };
  const terminal = { id: "p1", name: "typing", cwd: "/tmp", foreground: "", cols: 80, rows: 24, spaceId: id };
  await page.route(/\/api\/terminals(\?.*)?$/, (route) => route.fulfill({ json: [terminal] }));
  let sent = "";
  await page.routeWebSocket(/terminals\/p1\/stream/, (socket) => {
    socket.onMessage((message) => {
      if (typeof message !== "string") sent += message.toString("utf8");
    });
  });
  await page.goto(`/s/${id}/terminals`);
  await expect(page.getByTestId("terminal-view")).toHaveAttribute("data-state", "live");

  // A touch screen is tapped: a mouse click there leaves the fix off, by design.
  const terminalView = page.getByTestId("terminal");
  await (hasTouch ? terminalView.tap() : terminalView.click());
  await page.keyboard.insertText("é → 漢字 😀");
  await page.keyboard.type(" ok");
  await expect.poll(() => sent).toBe("é → 漢字 😀 ok");
});
