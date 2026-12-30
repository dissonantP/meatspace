import { writeFileSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";

// Logs in once: the server refuses password checks that overlap, so parallel tests share this session.
setup("log in", async ({ request, baseURL }) => {
  const login = await request.post("/api/login", { data: { password: process.env.MEATSPACE_E2E_PASSWORD } });
  expect(login.ok()).toBe(true);
  const state = await request.storageState();
  // A new server's notifications reach nobody, which would pop up over every test (e2e/overview.e2e.ts has pop-ups).
  const popped = JSON.stringify({ notifications: ["device", Date.now()] });
  const origin = new URL(baseURL ?? "").origin;
  state.origins = [{ origin, localStorage: [{ name: "meatspace.popped", value: popped }] }];
  writeFileSync("e2e/.auth.json", JSON.stringify(state));
});
