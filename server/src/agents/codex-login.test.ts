import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { codexLogin } from "./codex-login";

const ready = [
  { id: "claude" as const, status: "ready" as const },
  { id: "codex" as const, status: "ready" as const },
];

function setup(answer: () => Promise<unknown>) {
  const home = mkdtempSync(join(tmpdir(), "codex-login-"));
  writeFileSync(join(home, "auth.json"), "{}");
  let time = 0;
  let asked = 0;
  const login = codexLogin(
    home,
    () => {
      asked++;
      return answer();
    },
    () => time,
  );
  const status = async () => (await login.checked(ready))[1]?.status;
  return {
    login,
    status,
    asked: () => asked,
    later: (ms: number) => {
      time += ms;
    },
    loggedIn: () => utimesSync(join(home, "auth.json"), new Date(), new Date(Date.now() + 5000)),
  };
}

test("a login ChatGPT refuses reads as not logged in until the login file changes", async () => {
  let dead = true;
  const t = setup(async () => {
    if (dead) throw new Error("Codex: failed to fetch codex rate limits: 401 Unauthorized");
  });
  expect(await t.status()).toBe("not-logged-in");
  dead = false;
  expect(await t.status()).toBe("not-logged-in");
  t.loggedIn();
  expect(await t.status()).toBe("ready");
  expect(t.asked()).toBe(2);
});

test("any other failure leaves the status as it is", async () => {
  const t = setup(() => Promise.reject(new Error("Codex gave no usage within 30s")));
  expect(await t.status()).toBe("ready");
});

test("a refused session turns it not logged in at once, for as long as an answer holds", async () => {
  const t = setup(async () => undefined);
  t.login.refused();
  expect(await t.status()).toBe("not-logged-in");
  t.later(11 * 60_000);
  expect(await t.status()).toBe("ready");
});

test("a job that failed for the login has it asked about again", async () => {
  let dead = false;
  const t = setup(async () => {
    if (dead) throw new Error("401 Unauthorized");
  });
  expect(await t.status()).toBe("ready");
  dead = true;
  t.login.failed(new Error("some other thing"));
  expect(await t.status()).toBe("ready");
  t.login.failed(new Error("Your access token could not be refreshed"));
  expect(await t.status()).toBe("not-logged-in");
});

test("Codex is only asked about when its own status says it's logged in", async () => {
  const t = setup(async () => undefined);
  await t.login.checked([{ id: "codex", status: "not-found" }]);
  expect(t.asked()).toBe(0);
});

test("with no login file, the CLI's own answer stands", async () => {
  const login = codexLogin(mkdtempSync(join(tmpdir(), "codex-login-none-")), () =>
    Promise.reject(new Error("authentication required")),
  );
  expect((await login.checked(ready))[1]?.status).toBe("ready");
});
