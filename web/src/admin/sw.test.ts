import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

// The service worker (public/sw.js) on its own: what a push shows and what a tap on it opens.

const APP = "https://app.example";

function worker(windows: unknown[]) {
  const on: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: APP },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      on[type] = listener;
    },
    clients: { matchAll: vi.fn(async () => windows), openWindow: vi.fn(async () => null) },
    registration: { showNotification: vi.fn(async (_title: string, _options: { data: { url: string } }) => {}) },
  };
  runInNewContext(readFileSync(join(import.meta.dirname, "../../public/sw.js"), "utf8"), { self, URL, crypto });
  const fire = async (type: string, event: object) => {
    let done: unknown;
    on[type]?.({ ...event, waitUntil: (p: unknown) => (done = p) });
    await done;
  };
  const tap = (url: string) => fire("notificationclick", { notification: { data: { url }, close: () => {} } });
  return { self, fire, tap };
}

const openApp = (url = `${APP}/`) => ({ url, postMessage: vi.fn(), focus: vi.fn(async () => {}) });

test("a tap on another site's address opens it at once and leaves the open App alone", async () => {
  const app = openApp();
  const { self, tap } = worker([app]);
  const tapped = tap("https://paper.example/today");
  // Before anything is awaited: the tap's leave to open a window is brief.
  expect(self.clients.openWindow).toHaveBeenCalledWith("https://paper.example/today");
  await tapped;
  expect(app.postMessage).not.toHaveBeenCalled();
  expect(app.focus).not.toHaveBeenCalled();
});

test("a tap on the App's own page moves the open App, or opens it", async () => {
  const app = openApp();
  const open = worker([app]);
  await open.tap(`${APP}/s/x`);
  expect(app.postMessage).toHaveBeenCalledWith({ type: "open", url: `${APP}/s/x` });
  expect(open.self.clients.openWindow).not.toHaveBeenCalled();

  const closed = worker([]);
  await closed.tap(`${APP}/s/x`);
  expect(closed.self.clients.openWindow).toHaveBeenCalledWith(`${APP}/s/x`);
});

test("a tap on a Site page opens that page by itself, with the App open or closed", async () => {
  const page = `${APP}/site/x/articles/one?at=2#top`;
  for (const windows of [[openApp()], []]) {
    const { self, tap } = worker(windows);
    const tapped = tap(page);
    expect(self.clients.openWindow).toHaveBeenCalledWith(page);
    await tapped;
    for (const app of windows) {
      expect(app.postMessage).not.toHaveBeenCalled();
      expect(app.focus).not.toHaveBeenCalled();
    }
  }
});

test("a tap on the App's own page passes over an open Site page", async () => {
  const site = openApp(`${APP}/site/x/`);
  const app = openApp();
  await worker([site, app]).tap(`${APP}/s/x`);
  expect(app.postMessage).toHaveBeenCalled();
  expect(site.postMessage).not.toHaveBeenCalled();

  const alone = worker([site]);
  await alone.tap(`${APP}/s/x`);
  expect(alone.self.clients.openWindow).toHaveBeenCalledWith(`${APP}/s/x`);
});

test("an outside address that is one the device knows the App by opens only its start", async () => {
  const { self, fire } = worker([]);
  const push = (alert: object) => fire("push", { data: { json: () => alert } });
  await push({ url: `${APP}/s/other`, external: true });
  await push({ url: "https://paper.example/", external: true });
  await push({ url: "/s/x" });
  expect(self.registration.showNotification.mock.calls.map(([, { data }]) => data.url)).toEqual([
    `${APP}/`,
    "https://paper.example/",
    `${APP}/s/x`,
  ]);
});
