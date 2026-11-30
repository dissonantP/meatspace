import { type Browser, expect, type Page, test } from "@playwright/test";
import { fakePush } from "./fake-push";

// QA flows for Admin › Notifications › Devices with push (task 167). Full Chromium, which grants
// notification permission (see notifications-qa). The device list is app-wide, so these run in one
// project only and one at a time.
test.use({ channel: "chromium" });
test.skip(({ viewport }) => viewport?.width !== 1440, "app-wide device list, changed by one project only");
test.describe.configure({ mode: "serial" });

const ANDROID = "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const SHOTS = process.env.QA_SHOTS ?? "test-results";
const DEVICES = "/api/notifications/push/devices";

const panel = (page: Page, name: string) => page.locator(".ms-admin-section").getByRole("region", { name });
const pushSwitch = (page: Page) => panel(page, "This device").getByRole("switch", { name: "Push notifications" });
const rows = (page: Page) => panel(page, "Devices with push").locator(".ms-row");
const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
type Listed = { id: string; name: string; added?: string };
const listed = async (page: Page) => (await (await page.request.get(DEVICES)).json()) as Listed[];

async function clearDevices(page: Page) {
  for (const d of await listed(page)) await page.request.delete(`${DEVICES}/${d.id}`);
  expect(await listed(page)).toEqual([]);
}

/** A second browser (its own storage) signed in with `ua`, with push turned on from Admin. */
async function deviceWithPush(browser: Browser, ua: string, endpoint: string) {
  const context = await browser.newContext({ storageState: "e2e/.auth.json", userAgent: ua });
  await fakePush(context, endpoint);
  const p = await context.newPage();
  await p.goto("/admin/notifications");
  await pushSwitch(p).click();
  await expect(pushSwitch(p)).toBeChecked();
  return { context, page: p };
}

async function removeRow(page: Page, text: string | RegExp) {
  const row = rows(page).filter({ hasText: text });
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
}

test("empty: no device has push on", async ({ page }) => {
  await clearDevices(page);
  await page.goto("/admin/notifications");
  await expect(panel(page, "Devices with push")).toContainText("No device has push on");
  await expect(rows(page)).toHaveCount(0);
});

test("list names each device, this one first, never leaks the subscription; removed lost device gets no test, stays off, can rejoin", async ({
  page,
  context,
  browser,
}) => {
  await clearDevices(page);
  const lostEndpoint = `https://127.0.0.1:9/qa-lost-${stamp()}`;
  const lost = await deviceWithPush(browser, ANDROID, lostEndpoint);
  const other = await deviceWithPush(browser, IPHONE, `https://127.0.0.1:9/qa-iphone-${stamp()}`);
  const ownEndpoint = `https://127.0.0.1:9/qa-own-${stamp()}`;
  await fakePush(context, ownEndpoint);
  await page.goto("/admin/notifications");
  await pushSwitch(page).click();
  await expect(pushSwitch(page)).toBeChecked();

  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first()).toContainText("this device");
  await expect(rows(page).filter({ hasText: "Firefox on Android" })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: "Safari on iPhone" })).toHaveCount(1);
  const body = JSON.stringify(await listed(page));
  expect(body).not.toContain("127.0.0.1:9");
  expect(body).not.toContain("qa-auth");

  // Cancel keeps it.
  const lostRow = rows(page).filter({ hasText: "Firefox on Android" });
  await lostRow.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(page.getByRole("dialog")).toContainText("Remove Firefox on Android?");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(lostRow).toHaveCount(1);

  await removeRow(page, "Firefox on Android");
  await expect(lostRow).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);
  // The server no longer sends to it.
  expect((await page.request.post("/api/notifications/push/test", { data: { endpoint: lostEndpoint } })).status()).toBe(
    409,
  );
  // Survives a reload of the admin page.
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({ hasText: "Firefox on Android" })).toHaveCount(0);

  // The lost phone, browsing the App, never signs itself back up.
  const puts: string[] = [];
  lost.page.on("request", (r) => {
    if (r.method() === "PUT" && r.url().endsWith(DEVICES)) puts.push(r.url());
  });
  await lost.page.goto("/");
  await lost.page.waitForLoadState("networkidle");
  await lost.page.goto("/admin/notifications");
  await expect(pushSwitch(lost.page)).not.toBeChecked();
  await lost.page.reload();
  await expect(pushSwitch(lost.page)).not.toBeChecked();
  expect(puts).toEqual([]);
  expect((await listed(page)).map((d) => d.name).sort()).toEqual(["Chrome on Linux", "Safari on iPhone"].sort());

  // Turned on again deliberately, it's back.
  await pushSwitch(lost.page).click();
  await expect(pushSwitch(lost.page)).toBeChecked();
  await page.reload();
  await expect(rows(page).filter({ hasText: "Firefox on Android" })).toHaveCount(1);

  await lost.context.close();
  await other.context.close();
});

test("same-named devices are told apart by date; bad ids and no session are refused or harmless", async ({
  page,
  browser,
}) => {
  await clearDevices(page);
  const a = await deviceWithPush(browser, ANDROID, `https://127.0.0.1:9/qa-a-${stamp()}`);
  const b = await deviceWithPush(browser, ANDROID, `https://127.0.0.1:9/qa-b-${stamp()}`);
  await page.goto("/admin/notifications");
  const same = rows(page).filter({ hasText: "Firefox on Android" });
  await expect(same).toHaveCount(2);
  for (const r of await same.all()) await expect(r).toContainText(/· [A-Z][a-z]{2} \d+/);

  // An unknown or odd id removes nothing.
  for (const id of ["0000000000000000", "nope", "..%2F..", "%00"])
    expect((await page.request.delete(`${DEVICES}/${id}`)).status()).toBeLessThan(500);
  expect(await listed(page)).toHaveLength(2);

  // Without a session nothing is listed or removed.
  const origin = new URL(page.url()).origin;
  const [first] = await listed(page);
  expect((await fetch(`${origin}${DEVICES}`)).status).toBe(401);
  expect((await fetch(`${origin}${DEVICES}/${first?.id}`, { method: "DELETE" })).status).toBe(401);
  expect(await listed(page)).toHaveLength(2);

  // Removing one of the two removes only that one.
  await same.first().getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(same).toHaveCount(1);
  expect(await listed(page)).toHaveLength(1);
  await a.context.close();
  await b.context.close();
});

test("a failed load or remove says why, and retry works", async ({ page, browser }) => {
  await clearDevices(page);
  const lost = await deviceWithPush(browser, ANDROID, `https://127.0.0.1:9/qa-fail-${stamp()}`);
  let failGet = true;
  await page.route(`**${DEVICES}`, (route) =>
    failGet && route.request().method() === "GET"
      ? route.fulfill({ status: 500, json: { error: "boom" } })
      : route.fallback(),
  );
  await page.goto("/admin/notifications");
  await expect(page.locator(".ms-admin-section")).toContainText("boom");
  failGet = false;
  await page.getByRole("button", { name: /retry/i }).click();
  await expect(rows(page).filter({ hasText: "Firefox on Android" })).toHaveCount(1);

  await page.route(`**${DEVICES}/*`, (route) => route.fulfill({ status: 500, json: { error: "remove failed" } }));
  await removeRow(page, "Firefox on Android");
  await expect(page.getByRole("dialog")).toContainText("remove failed");
  await page.keyboard.press("Escape");
  await expect(rows(page).filter({ hasText: "Firefox on Android" })).toHaveCount(1);
  expect(await listed(page)).toHaveLength(1);
  await lost.context.close();
});

for (const [label, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
] as const)
  test(`screenshots: ${label}`, async ({ page, context, browser }) => {
    await clearDevices(page);
    const a = await deviceWithPush(browser, ANDROID, `https://127.0.0.1:9/qa-s1-${stamp()}`);
    const b = await deviceWithPush(browser, IPHONE, `https://127.0.0.1:9/qa-s2-${stamp()}`);
    await fakePush(context, `https://127.0.0.1:9/qa-s3-${stamp()}`);
    await page.setViewportSize(viewport);
    await page.goto("/admin/notifications");
    await pushSwitch(page).click();
    await expect(rows(page)).toHaveCount(3);
    await page.screenshot({ path: `${SHOTS}/push-devices-${label}.png`, fullPage: true });
    // Every row's menu is reachable at this width.
    for (const r of await rows(page).all()) {
      const more = r.getByRole("button", { name: "More" });
      // Within the width as laid out, then scrolled down to if it's below the fold.
      const box = await more.boundingBox();
      expect((box?.x ?? Infinity) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
      await more.scrollIntoViewIfNeeded();
      await expect(more).toBeInViewport();
    }
    await removeRow(page, "Safari on iPhone");
    await expect(rows(page)).toHaveCount(2);
    await page.screenshot({ path: `${SHOTS}/push-devices-${label}-removed.png`, fullPage: true });
    await a.context.close();
    await b.context.close();
  });

test("on a touch phone (390x844), the list shows ⋯ and a device is removed by tapping", async ({ page, browser }) => {
  await clearDevices(page);
  const a = await deviceWithPush(browser, ANDROID, `https://127.0.0.1:9/qa-t1-${stamp()}`);
  const b = await deviceWithPush(browser, IPHONE, `https://127.0.0.1:9/qa-t2-${stamp()}`);
  const phone = await browser.newContext({
    storageState: "e2e/.auth.json",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent: IPHONE,
  });
  const p = await phone.newPage();
  await p.goto("/admin/notifications");
  await expect(rows(p)).toHaveCount(2);
  await rows(p).last().scrollIntoViewIfNeeded();
  for (const r of await rows(p).all()) await expect(r.getByRole("button", { name: "More" })).toBeVisible();
  await p.screenshot({ path: `${SHOTS}/push-devices-touch.png` });
  const row = rows(p).filter({ hasText: "Firefox on Android" });
  await row.getByRole("button", { name: "More" }).tap();
  await p.getByRole("menuitem", { name: "Remove" }).tap();
  await p.screenshot({ path: `${SHOTS}/push-devices-touch-confirm.png` });
  await p.getByRole("dialog").getByRole("button", { name: "Remove" }).tap();
  await expect(row).toHaveCount(0);
  await p.screenshot({ path: `${SHOTS}/push-devices-touch-removed.png` });
  expect((await listed(page)).map((d) => d.name)).toEqual(["Safari on iPhone"]);
  await phone.close();
  await a.context.close();
  await b.context.close();
});

// From task 167's own flows, here so they share the serial run over the app-wide list.
test("a lost device is removed from another one and stops getting alerts", async ({ page, browser }, info) => {
  await clearDevices(page);
  // The lost phone turns push on.
  const { context: lost, page: phone } = await deviceWithPush(browser, ANDROID, `https://127.0.0.1:9/lost-${stamp()}`);
  await expect(rows(phone).filter({ hasText: "Firefox on Android" })).toContainText("this device");

  // From the laptop, it's listed by name and removed.
  await page.goto("/admin/notifications");
  const row = rows(page).filter({ hasText: "Firefox on Android" });
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText("this device");
  await expect(row).toContainText(/· [A-Z][a-z]{2} \d+/);
  await page.screenshot({ path: info.outputPath("devices.png"), fullPage: true });
  await removeRow(page, "Firefox on Android");
  await expect(row).toHaveCount(0);

  // Opened again, the phone shows push off rather than signing itself back up.
  await phone.reload();
  await expect(pushSwitch(phone)).not.toBeChecked();
  await expect(rows(phone).filter({ hasText: "Firefox on Android" })).toHaveCount(0);
  await lost.close();
});

test("this device's own row removed is like turning push off", async ({ page, context }) => {
  await clearDevices(page);
  await fakePush(context, `https://127.0.0.1:9/own-${stamp()}`);
  await page.goto("/admin/notifications");
  await pushSwitch(page).click();
  const own = rows(page).filter({ hasText: "this device" });
  await expect(own).toHaveCount(1);
  await removeRow(page, "this device");
  await expect(own).toHaveCount(0);
  await expect(pushSwitch(page)).not.toBeChecked();
});
