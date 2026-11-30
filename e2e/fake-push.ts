import type { BrowserContext } from "@playwright/test";

// Headless Chromium can't subscribe to a real push service, and tests must never send a real push.

/** A PushManager whose subscription goes nowhere, kept across reloads like a real one. */
export async function fakePush(context: BrowserContext, endpoint: string) {
  await context.grantPermissions(["notifications"]);
  await context.addInitScript((endpoint) => {
    const json = { endpoint, keys: { p256dh: "BQaKey", auth: "qa-auth" } };
    const sub = () => ({
      endpoint,
      toJSON: () => json,
      unsubscribe: async () => {
        localStorage.removeItem("qa-push");
        return true;
      },
    });
    PushManager.prototype.subscribe = async () => {
      localStorage.setItem("qa-push", "1");
      return sub() as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async () =>
      (localStorage.getItem("qa-push") ? sub() : null) as unknown as PushSubscription;
  }, endpoint);
}
