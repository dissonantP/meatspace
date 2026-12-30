// A link approved on the other side: two throwaway Meatspaces, with a stand-in for ssh that does what sshd would on the
// second: run the launcher for the user's own login, and, for the link's key, what its authorized_keys line says.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { linkNamed, logIn, type Server, started } from "./linked-servers";

const root = join(import.meta.dirname, "..");
const PROJECTS = ["phone", "tablet", "laptop", "wide"];
test.describe.configure({ mode: "serial" });

let a: Server;
let b: Server;
let folder = "";
let keys = "";

test.beforeAll(async () => {
  const port = 8760 + 10 * PROJECTS.indexOf(test.info().project.name);
  folder = join(tmpdir(), `meatspace-e2e-request-${port}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  a = await started(port);
  b = await started(port + 1);
  const theirs = join(tmpdir(), `meatspace-e2e-own-${port + 1}`);
  keys = join(theirs, "home", ".ssh", "authorized_keys");
  const serve = `${root}/node_modules/.bin/tsx ${root}/server/src/linked/serve.ts ${theirs}/config/peer.sock`;
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(folder, "host")]);
  const hostKey = readFileSync(join(folder, "host.pub"), "utf8").split(" ").slice(0, 2).join(" ");
  writeFileSync(join(folder, "known_hosts"), `debian ${hostKey}\n`);
  writeFileSync(
    join(folder, "ssh"),
    `#!/bin/sh
case " $* " in *" -G "*) printf 'hostname debian\\nport 22\\nuserknownhostsfile ${folder}/known_hosts\\n'; exit;; esac
for last; do :; done
[ "$last" = "sh .meatspace/link request" ] && exec ${serve} request
while [ $# -gt 1 ] && [ "$1" != -i ]; do shift; done
pub=$(cut -d' ' -f2 "$2.pub")
line=$(grep -F "$pub" ${keys}) || { echo "Permission denied (publickey)." >&2; exit 255; }
id=$(printf '%s' "$line" | sed "s/.*'\\(l[0-9a-f]*\\)'\\" .*/\\1/")
exec ${serve} "$id"
`,
  );
  chmodSync(join(folder, "ssh"), 0o755);
});

test.afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

test("a link is added on one side by its address and approved on the other", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/request-${name}-${info.project.name}.png` });
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links`);
  await page.getByRole("button", { name: "Add link" }).click();
  const add = page.getByRole("dialog", { name: "Add link" });
  await expect(add.getByRole("textbox", { name: "Its SSH address" })).toBeVisible();
  await shot("add");
  await add.getByText("Other ways").click();
  await shot("add-other-ways");
  await add.getByRole("radio", { name: "Reach it by another command" }).check();
  await add.getByLabel("Name").fill("debian");
  await add.getByLabel("Command that reaches it").fill(`${folder}/ssh debian`);
  await add.getByRole("button", { name: "Add", exact: true }).click();
  const dialled = page.getByRole("dialog", { name: "debian" });
  await expect(dialled.getByText("approve it in Admin")).toBeVisible();
  await shot("waiting");
  expect(existsSync(keys)).toBe(false);

  await logIn(page, b);
  await page.goto(`${b.base}/admin/overview`);
  await expect(page.getByText("wants to link with this Meatspace")).toBeVisible();
  await shot("overview");
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: /wants to link/i }).click();
  const ask = page.getByRole("dialog", { name: /wants to link/i });
  await shot("approve");
  await ask.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Nothing here is shared with it yet")).toBeVisible();
  await shot("approved");
  expect(readFileSync(keys, "utf8")).toMatch(/^restrict,command=".*" ssh-ed25519 /);

  await expect.poll(async () => (await linkNamed(a, "debian")).reachable, { timeout: 60_000 }).toBe(true);
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links`);
  await page.getByRole("button", { name: "debian" }).click();
  await expect(dialled.getByText("Connected", { exact: true })).toBeVisible();
  await shot("connected");

  // Removing it there takes its line out.
  const [theirs] = (await (await b.api.get("/api/linked")).json()) as { id: string }[];
  expect((await b.api.delete(`/api/linked/${theirs?.id}`)).status()).toBe(204);
  expect(readFileSync(keys, "utf8")).toBe("");
});

test("a rejected request says so, and can be made again", async ({ page }, info) => {
  const added = await a.api.post("/api/linked", {
    data: { kind: "dial", name: "again", command: [`${folder}/ssh`, "debian"] },
  });
  expect(added.status()).toBe(201);
  const [request] = (await (await b.api.get("/api/linked/requests")).json()) as { id: string }[];
  expect((await b.api.delete(`/api/linked/requests/${request?.id}`)).status()).toBe(204);
  await expect
    .poll(async () => ((await linkNamed(a, "again")) as { ask?: { state: string } }).ask?.state, { timeout: 60_000 })
    .toBe("gone");
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links`);
  await page.getByRole("button", { name: "again" }).click();
  const dialog = page.getByRole("dialog", { name: "again" });
  await page.screenshot({ path: `test-results/shots/request-rejected-${info.project.name}.png` });
  await dialog.getByRole("button", { name: "Ask again" }).click();
  await expect(dialog.getByText("approve it in Admin")).toBeVisible();
});
