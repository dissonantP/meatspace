import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture } from "../playwright.config";

// Task 170: Files and the Site for a space on another host, reached through its command prefix.
// The fake host's prefix (`env`) runs its commands on this machine, so its folders are fixture folders here.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space on the fake host with an Existing folder holding `files`. */
async function remoteSpace(page: Page, files: Record<string, string>) {
  const path = join(projectsFixture, unique("remote"));
  mkdirSync(path, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  const res = await page.request.post("/api/spaces", {
    data: { name: unique("Remote"), settings: { host: FAKE_HOST, folder: { kind: "existing", path } } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, path };
}

const tree = (page: Page) => page.getByRole("navigation", { name: "Docs" });
const editor = (page: Page) => page.locator(".ms-doc .ProseMirror");

test("Files on another host: the docs tree, a doc with its links, edits saved there, and All", async ({ page }) => {
  const { id, path } = await remoteSpace(page, {
    "README.md": "# Readme\n\nSee the [[docs/SPEC]].\n",
    "docs/SPEC.md": "# Spec\n\nThe dock is a bar.\n",
    "src/App.tsx": "export {}\n",
  });
  await page.goto(`/s/${id}/files/d/README`);
  await expect(editor(page)).toContainText("See the");
  // The link leads to a doc that's there.
  const link = editor(page).locator(".ms-wiki", { hasText: "docs/SPEC" });
  await expect(link).not.toHaveClass(/missing/);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/SPEC$`));
  await expect(editor(page)).toContainText("The dock is a bar.");
  await editor(page).getByText("The dock is a bar.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" It sticks.");
  await expect.poll(() => readFileSync(join(path, "docs/SPEC.md"), "utf8")).toContain("It sticks.");

  await page.goto(`/s/${id}/files/all`);
  const all = page.getByRole("navigation", { name: "Files" });
  await all.getByRole("button", { name: "src", exact: true }).click();
  await all.getByRole("button", { name: "App.tsx", exact: true }).click();
  const code = page.locator(".ms-code .ProseMirror");
  await expect(code).toHaveText("export {}\n");
  await expect(code.locator(".hljs-keyword")).toHaveText("export");
  // Edited there too, saved to the file on its host.
  await code.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("// there");
  await expect.poll(() => readFileSync(join(path, "src/App.tsx"), "utf8")).toBe("export {}\n// there");
});

test("a new doc in a space on another host is made in its folder there", async ({ page }) => {
  const { id, path } = await remoteSpace(page, { "README.md": "# Readme\n" });
  const res = await page.request.put(`/api/spaces/${id}/docs/notes/plan`, { data: { text: "# Plan\n" } });
  expect(res.status()).toBe(200);
  expect(readFileSync(join(path, "notes/plan.md"), "utf8")).toBe("# Plan\n");
  await page.goto(`/s/${id}/files/docs`);
  await expect(tree(page).getByRole("button", { name: "notes", exact: true })).toBeVisible();
});

test("the Site on another host: Create site, its pages and a handler writing in the space's folder", async ({
  page,
}) => {
  const { id, path } = await remoteSpace(page, {});
  await page.goto(`/s/${id}/site`);
  await page.getByRole("button", { name: "Create site" }).click();
  const frame = page.frameLocator("iframe.ms-site-frame");
  await expect(frame.getByRole("heading")).toBeVisible();
  expect(existsSync(join(path, "site/index.html"))).toBe(true);

  writeFileSync(
    join(path, "site/index.html"),
    `<button onclick="fetch('handlers/save',{method:'POST',body:'saved'}).then(r=>r.json()).then(j=>document.body.append(j.text))">Save</button>`,
  );
  mkdirSync(join(path, "site/handlers"));
  writeFileSync(join(path, "site/handlers/text.js"), `export const text = (t) => ({ text: t });`);
  writeFileSync(
    join(path, "site/handlers/save.js"),
    `import { text } from "./text.js";
    export default async ({ request, files }) => { await files.write("out.txt", await request.text()); return text(await files.read("out.txt")); };`,
  );
  await page.getByRole("button", { name: "Reload" }).click();
  await frame.getByRole("button", { name: "Save" }).click();
  await expect(frame.getByText("saved")).toBeVisible();
  expect(readFileSync(join(path, "out.txt"), "utf8")).toBe("saved");
});
