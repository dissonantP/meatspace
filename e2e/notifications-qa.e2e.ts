import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";
import { fakePush } from "./fake-push";

// QA flows for Admin › Notifications (tasks 145, 146, 147).
//
// Headless Chromium can't subscribe to a real push service, and these tests must never send a real
// push or Pushover message. So the browser's PushManager is replaced by one that hands out a
// subscription to an address nothing listens on (the server's send fails, which the test checks it
// says), and an alert is shown by the service worker directly before it's tapped. Pushover's test is never
// pressed here, and Pushover is never the default while its keys are set.
// Full Chromium ("chromium" channel), not the headless shell, which refuses notification permission.
test.use({ channel: "chromium" });
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const panel = (page: Page, name: string) => page.locator(".ms-admin-section").getByRole("region", { name });
const pushSwitch = (page: Page) => panel(page, "This device").getByRole("switch", { name: "Push notifications" });
const stampOf = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const SHOTS = process.env.QA_SHOTS ?? "test-results";

const pushTest = (page: Page, endpoint: string) =>
  page.request.post("/api/notifications/push/test", { data: { endpoint } });

async function newSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

const shown = (page: Page) =>
  page.evaluate(async () =>
    (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({
      title: n.title,
      body: n.body,
      url: (n.data as { url: string }).url,
    })),
  );

test("push on this device: permission asked, subscription saved, Send a test goes to it, off stops it", async ({
  page,
  context,
}, info) => {
  const endpoint = `https://127.0.0.1:9/qa-${stampOf()}`;
  await fakePush(context, endpoint);
  await page.goto("/admin/notifications");
  await expect(pushSwitch(page)).not.toBeChecked();
  const saved = page.waitForRequest((r) => r.method() === "PUT" && r.url().endsWith("/push/devices"));
  await pushSwitch(page).click();
  expect((await saved).postDataJSON()).toEqual({ endpoint, keys: { p256dh: "BQaKey", auth: "qa-auth" } });
  await expect(pushSwitch(page)).toBeChecked();
  expect(await page.evaluate(() => Notification.permission)).toBe("granted");
  // The default notifier's warning that no device has push on is gone now that this one has.
  await expect(panel(page, "Default notifier")).not.toContainText("No device has push on");

  // Send a test: the server sends it to this device's push service (which isn't there, so it says why).
  const sent = page.waitForRequest((r) => r.url().endsWith("/push/test"));
  await panel(page, "This device").getByRole("button", { name: "Send a test" }).click();
  expect((await sent).postDataJSON()).toEqual({ endpoint });
  await expect(panel(page, "This device")).toContainText("the push service refused it");
  await page.screenshot({ path: info.outputPath("push-on.png"), fullPage: true });

  // Still on after a reload.
  await page.reload();
  await expect(pushSwitch(page)).toBeChecked();

  // Off: the server forgets the device, so nothing more goes to it.
  await pushSwitch(page).click();
  await expect(pushSwitch(page)).not.toBeChecked();
  await expect(panel(page, "This device").getByRole("button", { name: "Send a test" })).toHaveCount(0);
  await expect.poll(async () => (await pushTest(page, endpoint)).status()).toBe(409);
  expect(await (await pushTest(page, endpoint)).json()).toEqual({ error: "push is off on this device" });
  await page.reload();
  await expect(pushSwitch(page)).not.toBeChecked();
});

test("permission refused: push stays off and says why", async ({ page, context }) => {
  await context.addInitScript(() => {
    Notification.requestPermission = async () => "denied";
  });
  await page.goto("/admin/notifications");
  await pushSwitch(page).click();
  await expect(panel(page, "This device")).toContainText("Notifications are blocked for this site");
  await expect(pushSwitch(page)).not.toBeChecked();
});

test("tapping an alert opens its space", async ({ page, context }, info) => {
  await fakePush(context, `https://127.0.0.1:9/qa-${stampOf()}`);
  const name = `Alerted ${stampOf()}`;
  const id = await newSpace(page, name);
  // Turning push on registers the service worker.
  await page.goto("/admin/notifications");
  await pushSwitch(page).click();
  await expect(pushSwitch(page)).toBeChecked();
  await page.evaluate(() => navigator.serviceWorker.ready);
  const url = new URL(`/s/${encodeURIComponent(id)}`, page.url()).href;
  // The alert as sw.js shows it (delivering a push through CDP proved unreliable, so it isn't tested here).
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(
    ({ name, url }) =>
      (self as unknown as ServiceWorkerGlobalScope).registration.showNotification(name, {
        body: "is blocked: Run ls",
        data: { url },
      }),
    { name, url },
  );
  await expect.poll(() => shown(page)).toContainEqual({ title: name, body: "is blocked: Run ls", url });

  // A tap (the notification's click event in the service worker) moves the open App to the space.
  await worker.evaluate(async () => {
    const [n] = await (self as unknown as ServiceWorkerGlobalScope).registration.getNotifications();
    self.dispatchEvent(new NotificationEvent("notificationclick", { notification: n as Notification }));
  });
  await expect(page).toHaveURL(url);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.screenshot({ path: info.outputPath("tapped.png") });
});

// App-wide settings: changed in one project only, so the widths don't race each other.
test.describe("app-wide settings", () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, "app-wide settings, changed by one project only");

  test("each event's switch saves and survives a reload", async ({ page }) => {
    await page.goto("/admin/notifications");
    const alerts = panel(page, "Alert me when a space");
    const crashed = alerts.getByRole("switch", { name: "crashed" });
    await expect(crashed).toBeChecked();
    await crashed.click();
    await expect
      .poll(async () => ((await (await page.request.get("/api/notifications")).json()) as { events: unknown }).events)
      .toEqual({ blocked: true, crashed: false, updates: true });
    await page.reload();
    await expect(crashed).not.toBeChecked();
    await expect(alerts.getByRole("switch", { name: "is blocked" })).toBeChecked();
    await expect(alerts.getByRole("switch", { name: "has new updates" })).toBeChecked();
    await crashed.click();
    await expect
      .poll(async () => ((await (await page.request.get("/api/notifications")).json()) as { events: unknown }).events)
      .toEqual({ blocked: true, crashed: true, updates: true });
  });

  test("Pushover keys are masked, never come back from the API, and Send a test needs both", async ({ page }) => {
    const secrets = { user: `uqa${stampOf()}secret`, token: `aqa${stampOf()}secret` };
    const bodies: string[] = [];
    page.on("response", async (r) => {
      if (r.url().includes("/api/notifications")) bodies.push(await r.text().catch(() => ""));
    });
    await page.goto("/admin/notifications");
    const pushover = panel(page, "Pushover");
    const user = pushover.getByLabel("User key");
    const token = pushover.getByLabel("App token");
    const sendTest = pushover.getByRole("button", { name: "Send a test" });
    await expect(user).toHaveAttribute("type", "password");
    await expect(token).toHaveAttribute("type", "password");
    await expect(user).toHaveAttribute("placeholder", "Not set");
    await expect(sendTest).toBeDisabled();
    await user.fill(secrets.user);
    await expect(sendTest).toBeDisabled();
    await token.fill(secrets.token);
    await expect
      .poll(
        async () => ((await (await page.request.get("/api/notifications")).json()) as { pushover: unknown }).pushover,
      )
      .toEqual({ userKey: true, appToken: true });
    await expect(sendTest).toBeEnabled();
    await page.reload();
    await expect(user).toHaveValue("");
    await expect(user).not.toHaveAttribute("placeholder", "Not set");
    await expect(token).toHaveValue("");
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).not.toContain(secrets.user);
      expect(body).not.toContain(secrets.token);
    }
    expect(await page.content()).not.toContain(secrets.user);
    // Cleared again, so no other test's alert could go to Pushover.
    const cleared = await page.request.patch("/api/notifications", {
      data: { pushover: { userKey: "", appToken: "" } },
    });
    expect(cleared.ok()).toBe(true);
  });

  test("the default notifier saves and survives a reload", async ({ page }) => {
    // No Pushover keys are set, so choosing Pushover can't send anything.
    const settings = async () =>
      (await (await page.request.get("/api/notifications")).json()) as {
        notifier: string;
        pushover: { userKey: boolean; appToken: boolean };
      };
    expect((await settings()).pushover).toEqual({ userKey: false, appToken: false });
    await page.goto("/admin/notifications");
    const group = panel(page, "Default notifier").getByRole("radiogroup", { name: "Default notifier" });
    await group.getByText("Pushover", { exact: true }).click();
    await expect.poll(async () => (await settings()).notifier).toBe("pushover");
    await page.reload();
    await expect(group.getByRole("radio", { name: /Pushover/ })).toBeChecked();
    await group.getByText("Device push", { exact: true }).click();
    await expect.poll(async () => (await settings()).notifier).toBe("device");
  });
});

test("the section fits at each width", async ({ page }, info) => {
  await page.goto("/admin/notifications");
  await expect(pushSwitch(page)).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SHOTS}/qa-notifications-${info.project.name}.png`, fullPage: true });
});
