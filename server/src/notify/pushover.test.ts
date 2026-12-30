import { expect, test, vi } from "vitest";
import { pushoverSend } from "./pushover";

test("an outside address is a link to the site, the App's own one to Meatspace", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response("{}"));
  const keys = { userKey: "u", appToken: "a" };
  const alert = { title: "box: Paper", body: "paper.example\nNew article", url: "https://paper.example/today" };
  await pushoverSend(keys, { ...alert, external: true }, fetcher);
  await pushoverSend(keys, alert, fetcher);
  const sent = fetcher.mock.calls.map(([, init]) => Object.fromEntries(init?.body as URLSearchParams));
  expect(sent).toMatchObject([
    { url: alert.url, url_title: "Open the site", message: alert.body },
    { url: alert.url, url_title: "Open in Meatspace" },
  ]);
});
