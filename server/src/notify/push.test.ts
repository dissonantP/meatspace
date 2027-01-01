import { expect, test, vi } from "vitest";
import { PushDevices } from "./push";
import type { NotificationStore } from "./store";

const sendNotification = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("web-push", () => ({ sendNotification, generateVAPIDKeys: vi.fn() }));

test("a push is urgent, so a phone that's asleep shows it at once", async () => {
  const device = { endpoint: "https://push.example.com/1", keys: { p256dh: "p", auth: "a" }, name: "Phone", added: "" };
  const store = { devices: [device], vapid: () => ({ publicKey: "pub", privateKey: "priv" }) };
  await new PushDevices(store as unknown as NotificationStore).alert({ title: "Hub", body: "Done", url: "/s/1" });
  expect(sendNotification).toHaveBeenCalledWith(
    device,
    expect.any(String),
    expect.objectContaining({ urgency: "high" }),
  );
});
