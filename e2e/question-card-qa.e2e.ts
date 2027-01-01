import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for 105 (question card): the user flows' edges, beyond e2e/question-card.e2e.ts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const card = (page: Page) => chat(page).locator(".ms-ask");
const send = (page: Page) => card(page).getByRole("button", { name: "Send", exact: true });
const lastUser = (page: Page) => chat(page).locator(".ms-chat-user").last();
const lastAgent = (page: Page) => chat(page).locator(".ms-chat-agent").last();

async function newSpace(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Question QA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}

async function ask(page: Page, questions: unknown[]) {
  const id = await newSpace(page);
  await page.goto(`/s/${id}`);
  const box = chat(page).getByRole("textbox", { name: "Message" });
  await box.fill(`ask user ${JSON.stringify({ questions })}`);
  await box.press("Control+Enter");
  await expect(card(page)).toBeVisible();
  return id;
}

const db = {
  question: "Which database?",
  header: "Database",
  multiSelect: false,
  options: [
    { label: "Postgres", description: "Relational, runs as a server" },
    { label: "SQLite", description: "A file" },
  ],
};
const extras = {
  question: "Which extras?",
  header: "Extras",
  multiSelect: true,
  options: [{ label: "Redis", description: "A cache" }, { label: "Search" }],
};

test("an open card survives a reload and can still be answered", async ({ page }) => {
  await ask(page, [db, extras]);
  await card(page)
    .getByRole("radio", { name: /Postgres/ })
    .check();
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(card(page).getByText("Which extras?")).toBeVisible();
  await expect(card(page).getByText("A cache")).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await card(page)
    .getByRole("radio", { name: /SQLite/ })
    .check();
  await card(page)
    .getByRole("checkbox", { name: /Search/ })
    .check();
  await send(page).click();
  await expect(card(page)).toHaveCount(0);
  await expect(lastUser(page)).toHaveText("Database: SQLite\nExtras: Search");
  await expect(lastAgent(page)).toHaveText(
    `answers: ${JSON.stringify({ "Which database?": "SQLite", "Which extras?": "Search" })}`,
  );
});

test("unanswered stays unanswered: blank Other, unchecked multi-select, and Enter doesn't send", async ({ page }) => {
  await ask(page, [db, extras]);
  const [q1, q2] = [
    card(page).getByRole("group", { name: /Which database/ }),
    card(page).getByRole("group", { name: /Which extras/ }),
  ];
  await q1.getByRole("textbox", { name: "Other answer" }).fill("   ");
  await q2.getByRole("checkbox", { name: /Redis/ }).check();
  await expect(send(page)).toBeDisabled();
  // Enter in Other's field with a question unanswered sends nothing.
  await q1.getByRole("textbox", { name: "Other answer" }).press("Enter");
  await expect(card(page)).toBeVisible();
  await q2.getByRole("checkbox", { name: /Redis/ }).uncheck();
  await q1.getByRole("radio", { name: /Postgres/ }).check();
  await expect(send(page)).toBeDisabled();
  await q2.getByRole("checkbox", { name: /Redis/ }).check();
  await expect(send(page)).toBeEnabled();
});

test("single-select: Other replaces a picked option; Enter in Other sends when all are answered", async ({ page }) => {
  await ask(page, [db]);
  await card(page)
    .getByRole("radio", { name: /Postgres/ })
    .check();
  await card(page).getByRole("textbox", { name: "Other answer" }).fill("CockroachDB");
  await expect(card(page).getByRole("radio", { name: /Postgres/ })).not.toBeChecked();
  await card(page).getByRole("textbox", { name: "Other answer" }).press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(lastUser(page)).toHaveText("CockroachDB");
  await expect(lastAgent(page)).toHaveText(`answers: ${JSON.stringify({ "Which database?": "CockroachDB" })}`);
});

test("four questions of four options each all show, by keyboard too, and answer in order", async ({ page }, info) => {
  const long = "A much longer description that has to wrap on a phone without being clipped at the edge of the card";
  const qs = ["Alpha", "Beta", "Gamma", "Delta"].map((h, i) => ({
    question: `Question ${h}: which one do you want for this part of the build?`,
    header: h,
    multiSelect: i % 2 === 1,
    options: [1, 2, 3, 4].map((n) => ({ label: `${h} ${n}`, description: n === 1 ? long : `Option ${n}` })),
  }));
  await ask(page, qs);
  await expect(card(page).getByRole("group")).toHaveCount(4);
  await expect(card(page).getByRole("radio")).toHaveCount(2 * 5);
  await expect(card(page).getByRole("checkbox")).toHaveCount(2 * 5);
  await page.screenshot({ path: info.outputPath("four-questions.png"), fullPage: true });
  // The card doesn't overflow sideways.
  const overflow = await card(page).evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Keyboard: focus the first radio, arrow to the second option.
  await card(page)
    .getByRole("radio", { name: /Alpha 1/ })
    .focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await expect(card(page).getByRole("radio", { name: /Alpha 2/ })).toBeChecked();
  await card(page)
    .getByRole("checkbox", { name: /Beta 3/ })
    .focus();
  await page.keyboard.press("Space");
  await expect(card(page).getByRole("checkbox", { name: /Beta 3/ })).toBeChecked();
  await card(page)
    .getByRole("radio", { name: /Gamma 4/ })
    .check();
  await card(page)
    .getByRole("checkbox", { name: /Delta 1/ })
    .check();
  await card(page)
    .getByRole("checkbox", { name: /Delta 4/ })
    .check();
  await send(page).focus();
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(lastUser(page)).toHaveText("Alpha: Alpha 2\nBeta: Beta 3\nGamma: Gamma 4\nDelta: Delta 1, Delta 4");
  const q = (h: string) => `Question ${h}: which one do you want for this part of the build?`;
  await expect(lastAgent(page)).toHaveText(
    `answers: ${JSON.stringify({ [q("Alpha")]: "Alpha 2", [q("Beta")]: "Beta 3", [q("Gamma")]: "Gamma 4", [q("Delta")]: "Delta 1, Delta 4" })}`,
  );
});

test("answered in one tab, the other tab drops the card and shows the answer", async ({ page, context }) => {
  const id = await ask(page, [db]);
  const other = await context.newPage();
  await other.goto(`/s/${id}`);
  await expect(card(other)).toBeVisible();
  await card(page)
    .getByRole("radio", { name: /SQLite/ })
    .check();
  // A double click sends one answer, without an error.
  await send(page).dblclick();
  await expect(card(page)).toHaveCount(0);
  await expect(card(other)).toHaveCount(0);
  await expect(lastUser(other)).toHaveText("SQLite");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(1);
});

test("a cancelled turn takes the card away without an answer", async ({ page }) => {
  const id = await ask(page, [db]);
  expect((await page.request.post(`/api/spaces/${id}/agent/cancel`)).ok()).toBe(true);
  await expect(card(page)).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(1);
  await page.reload();
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(1);
  await expect(card(page)).toHaveCount(0);
});

test("screenshot: two questions answered part way", async ({ page }, info) => {
  await ask(page, [db, extras]);
  await card(page)
    .getByRole("radio", { name: /Postgres/ })
    .check();
  await card(page)
    .getByRole("group", { name: /Which extras/ })
    .getByRole("textbox", { name: "Other answer" })
    .fill("Kafka");
  await page.screenshot({ path: info.outputPath("two-questions.png") });
});
