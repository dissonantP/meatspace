import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { Auth, authPath } from "./store";
import { makeTestConfig, TEST_PASSWORD } from "./testing";

const emptyConfig = () => mkdtempSync(join(tmpdir(), "meatspace-config-"));

test("without a password it's first run, and no password checks out", async () => {
  const auth = new Auth(emptyConfig());
  expect(auth.hasPassword()).toBe(false);
  expect(auth.firstRun()).toBe(true);
  expect(await auth.check("")).toBe(false);
});

test("generates the secret once, and again after a password change", async () => {
  const configDir = await makeTestConfig();
  const { secret } = new Auth(configDir);
  expect(new Auth(configDir).secret).toBe(secret);
  await new Auth(configDir).setPassword("new password");
  const auth = new Auth(configDir);
  expect(auth.secret).not.toBe(secret);
  expect(await auth.check("new password")).toBe(true);
  expect(await auth.check(TEST_PASSWORD)).toBe(false);
});

test("a password set by first run keeps it going until Start, across restarts", async () => {
  const configDir = emptyConfig();
  const auth = new Auth(configDir);
  const { secret } = auth;
  await auth.setPassword("pw", { setupPending: true });
  expect(auth.secret).not.toBe(secret);
  expect(new Auth(configDir).firstRun()).toBe(true);
  auth.finishSetup();
  const restarted = new Auth(configDir);
  expect(restarted.firstRun()).toBe(false);
  expect(await restarted.check("pw")).toBe(true);
});

test("a password from before first run existed isn't first run", async () => {
  expect(new Auth(await makeTestConfig()).firstRun()).toBe(false);
});

test("auth.json is readable only by its owner", async () => {
  const configDir = await makeTestConfig();
  new Auth(configDir);
  expect(statSync(authPath(configDir)).mode & 0o777).toBe(0o600);
});

test("a password set from the shell is used by the running server without a restart, with its new secret", async () => {
  const configDir = await makeTestConfig();
  const running = new Auth(configDir);
  const { secret } = running;
  // What `npm run set-password` does: its own Auth on the same file.
  await new Auth(configDir).setPassword("from the shell");
  expect(await running.check("from the shell")).toBe(true);
  expect(await running.check(TEST_PASSWORD)).toBe(false);
  expect(running.secret).not.toBe(secret);
});

test("a file that's broken or gone leaves the password it had", async () => {
  const configDir = await makeTestConfig();
  const running = new Auth(configDir);
  const { secret } = running;
  writeFileSync(authPath(configDir), "{ half written");
  expect(await running.check(TEST_PASSWORD)).toBe(true);
  writeFileSync(authPath(configDir), "{}\n");
  expect(await running.check(TEST_PASSWORD)).toBe(true);
  expect(running.secret).toBe(secret);
});

test("watch tells of a secret set from the shell, not of one this server set", async () => {
  const configDir = await makeTestConfig();
  const running = new Auth(configDir);
  const told = vi.fn();
  const stop = running.watch(told, { interval: 20 });
  try {
    await running.setPassword("from Admin");
    await new Promise((r) => setTimeout(r, 200));
    expect(told).not.toHaveBeenCalled();
    await new Auth(configDir).setPassword("from the shell");
    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
  } finally {
    stop();
  }
});
