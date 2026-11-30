import { expect, test } from "@playwright/test";

// The skills list in Admin › Instructions & skills: every visibility select is the same width and right-aligned (task 253).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

test("skill visibility selects line up", async ({ page }, info) => {
  const skills: [string, string][] = [
    ["app-design", "Visual design rules for apps we build: avoid generic AI-looking defaults"],
    ["web-host", "Host a small web app or static files"],
    ["autodev", "Autonomous development of a project"],
    ["audio-devices", "Build, edit, debug, and validate audio devices"],
    ["my-environment", "How the user's environment, the Pi, works and behaves"],
  ];
  for (const [name, description] of skills) {
    await page.request.post("/api/instructions/skills", { data: { name, description, body: "" } });
  }
  await page.request.put("/api/settings/skill-overrides/autodev", { data: { visibility: "off" } });
  for (const [name, size] of [
    ["desktop", { width: 1280, height: 800 }],
    ["phone", { width: 360, height: 780 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.goto("/admin/instructions");
    const selects = page.locator(".ms-skill-vis .ms-select");
    await expect(selects.first()).toBeVisible();
    const boxes = await selects.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.width)];
      }),
    );
    expect(new Set(boxes.map((b) => b.join())).size).toBe(1);
    await page.screenshot({ path: info.outputPath(`skills-${name}.png`) });
  }
});
