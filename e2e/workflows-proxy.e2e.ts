import { createServer, request } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { unexpected } from "./editor-errors";

/**
 * The App behind a stand-in for a login proxy (Traefik with Authelia): a request without the proxy's
 * cookie is redirected to another origin. The cookie is SameSite=Lax, so the browser leaves it off
 * what a sandboxed frame's opaque origin asks for.
 */
async function loginProxy(page: Page, app: URL) {
  const server = createServer((req, res) => {
    if (req.url === "/proxy-login") return res.end("Log in");
    if (!req.headers.cookie?.includes("login_proxy=in")) {
      const { port } = server.address() as AddressInfo;
      return res.writeHead(302, { location: `http://localhost:${port}/proxy-login` }).end();
    }
    const onward = request(
      { host: app.hostname, port: app.port, method: req.method, path: req.url, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    onward.on("error", () => res.destroy());
    req.pipe(onward);
  });
  server.on("upgrade", (req, socket, head) => {
    const onward = connect(Number(app.port), app.hostname, () => {
      const headers = req.rawHeaders.flatMap((h, i, all) => (i % 2 ? [] : [`${h}: ${all[i + 1]}`]));
      onward.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
      onward.write(head);
      socket.pipe(onward).pipe(socket);
    });
    onward.on("error", () => socket.destroy());
    socket.on("error", () => onward.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await page.context().addCookies([{ name: "login_proxy", value: "in", url, sameSite: "Lax", httpOnly: true }]);
  return {
    url,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

const unique = () => `proxied-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test("the editor works behind a login proxy, asking for nothing after its page", async ({ page, baseURL }, info) => {
  // Loads the editor three times.
  test.slow();
  const proxy = await loginProxy(page, new URL(baseURL ?? ""));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const frameRequests: string[] = [];
  page.on("request", (r) => {
    if (!r.serviceWorker() && r.frame() !== page.mainFrame() && !r.url().startsWith("data:"))
      frameRequests.push(r.url());
  });
  const name = unique();
  expect((await page.request.post("/api/flows", { data: { name } })).status()).toBe(201);

  const frame = page.frameLocator('iframe[title="Workflow editor"]');
  const nodes = frame.locator(".react-flow__node");
  try {
    await page.goto(`${proxy.url}/admin/workflows/${name}`);
    await expect(nodes).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByRole("status")).toBeHidden();
    if (info.project.name === "phone") await frame.getByRole("button", { name: "Add step" }).click();
    await frame.locator('[data-tour="add-prompt-button"]').click();
    await expect(nodes).toHaveCount(3);
    await frame.getByRole("button", { name: "Close", exact: true }).click();
    // A pop-up about something else sits over Save.
    const popUp = page.getByRole("button", { name: /^Dismiss / }).first();
    if (await popUp.isVisible()) await popUp.click();
    await frame.locator('[data-tour="save-button"]').click();
    await expect
      .poll(async () => (await (await page.request.get(`/api/flows/${name}`)).json()).definition.nodes.length)
      .toBe(3);

    await page.reload();
    await expect(nodes).toHaveCount(3, { timeout: 30_000 });
    // The editor fits the flow to the screen shortly after loading it.
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath("editor-behind-proxy.png") });

    // The same editor in a space's Workflows tab.
    const created = await page.request.post("/api/spaces", { data: { name: unique() } });
    const space = (await created.json()).id;
    await page.goto(`${proxy.url}/s/${space}/tasks/${name}`);
    await expect(nodes).toHaveCount(3, { timeout: 30_000 });
    await expect(page.getByRole("status")).toBeHidden();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath("editor-pane-behind-proxy.png") });
    expect(frameRequests).toEqual(Array(3).fill(`${proxy.url}/flow-editor/`));
    expect(unexpected(errors)).toEqual([]);
  } finally {
    proxy.close();
  }
});

test("an editor that doesn't come up says so, and Retry loads it", async ({ page }, info) => {
  const name = unique();
  expect((await page.request.post("/api/flows", { data: { name } })).status()).toBe(201);
  await page.clock.install();
  await page.route("**/flow-editor/", (route) => route.fulfill({ contentType: "text/html", body: "" }));
  await page.goto(`/admin/workflows/${name}`);
  await expect(page.getByRole("status")).toBeVisible();
  await page.screenshot({ path: info.outputPath("editor-loading.png") });
  await page.clock.fastForward("01:00");
  await expect(page.getByRole("alert")).toContainText("didn’t start");
  await page.screenshot({ path: info.outputPath("editor-failed.png") });
  await page.unroute("**/flow-editor/");
  await page.getByRole("button", { name: "Retry" }).click();
  const nodes = page.frameLocator('iframe[title="Workflow editor"]').locator(".react-flow__node");
  await expect(nodes).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByRole("alert")).toBeHidden();
});
