import { expect, test as setup } from "@playwright/test";

// Logs in once: the server refuses password checks that overlap, so parallel tests share this session.
setup("log in", async ({ request }) => {
  const login = await request.post("/api/login", { data: { password: process.env.MEATSPACE_E2E_PASSWORD } });
  expect(login.ok()).toBe(true);
  await request.storageState({ path: "e2e/.auth.json" });
});
