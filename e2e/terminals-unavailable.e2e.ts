import { expect, test } from "@playwright/test";

// The Terminals tab where herdr-core can't be had (task 598). The answer is stood in for the server's, whose own
// socket is a named one here.

const COMMAND = "curl -fsSL https://releases.herdr.dev/core/install.sh | sh";

test("says why there are no terminals, with the command that puts it right to copy", async ({ page }, info) => {
  await page.goto("/");
  const res = await page.request.post("/api/spaces", { data: { name: `No shells ${Date.now().toString(36)}` } });
  const { id } = (await res.json()) as { id: string };
  await page.route(/\/api\/terminals(\?|$)/, (route) =>
    route.fulfill({
      status: 503,
      json: {
        error: `Terminals need herdr-core, which isn't installed on the machine Meatspace runs on. Run this there, then try again:\n${COMMAND}`,
      },
    }),
  );
  await page.goto(`/s/${id}/terminals`);
  await expect(page.getByText("which isn't installed")).toBeVisible();
  await expect(page.getByText(COMMAND)).toBeVisible();
  await expect(page.getByRole("button", { name: /retry|try again/i })).toBeVisible();
  await page.screenshot({ path: info.outputPath("terminals-unavailable.png") });
});
