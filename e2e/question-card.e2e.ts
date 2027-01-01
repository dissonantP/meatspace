import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const card = (page: Page) => chat(page).locator(".ms-ask");

/** A new space on the fake host, open on its Chat tab, whose agent asks AskUserQuestion's `questions`. */
async function ask(page: Page, questions: unknown[]) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Question ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  const box = chat(page).getByRole("textbox", { name: "Message" });
  await box.fill(`ask user ${JSON.stringify({ questions })}`);
  await box.press("Control+Enter");
  await expect(card(page)).toBeVisible();
  return id;
}

test("one question: pick an option and send; the answer shows as your message and the agent goes on", async ({
  page,
}) => {
  await ask(page, [
    {
      question: "Which database?",
      header: "Database",
      multiSelect: false,
      options: [
        { label: "Postgres", description: "Relational, runs as a server" },
        { label: "SQLite", description: "A file" },
      ],
    },
  ]);
  await expect(card(page).getByText("Which database?")).toBeVisible();
  await expect(card(page).getByText("Relational, runs as a server")).toBeVisible();
  const send = card(page).getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await card(page)
    .getByRole("radio", { name: /SQLite/ })
    .check();
  await send.click();
  await expect(card(page)).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-user").last()).toHaveText("SQLite");
  // The answer stands in for the AskUserQuestion call that asked it.
  await expect(chat(page).getByText("AskUserQuestion")).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText(
    `answers: ${JSON.stringify({ "Which database?": "SQLite" })}`,
  );
});

test("two questions, one multi-select: both must be answered, Other with text included", async ({ page }) => {
  const id = await ask(page, [
    {
      question: "Which database?",
      header: "Database",
      multiSelect: false,
      options: [{ label: "Postgres" }, { label: "SQLite" }],
    },
    {
      question: "Which extras?",
      header: "Extras",
      multiSelect: true,
      options: [{ label: "Redis", description: "A cache" }, { label: "Search" }],
    },
  ]);
  const [db, extras] = [
    card(page).getByRole("group", { name: /Which database/ }),
    card(page).getByRole("group", { name: /Which extras/ }),
  ];
  const send = card(page).getByRole("button", { name: "Send", exact: true });
  // A card taller than the log (on a phone) opens at its top.
  await expect(db.getByText("Which database?")).toBeInViewport();
  await expect(extras.getByRole("checkbox")).toHaveCount(3);

  // Other's text answers the first; typing in it picks it.
  await db.getByRole("textbox", { name: "Other answer" }).fill("Mongo");
  await expect(db.getByRole("radio", { name: "Other" })).toBeChecked();
  await expect(send).toBeDisabled();

  await extras.getByRole("checkbox", { name: /Redis/ }).check();
  await extras.getByRole("checkbox", { name: /Search/ }).check();
  await extras.getByRole("textbox", { name: "Other answer" }).fill("Kafka");
  await expect(send).toBeEnabled();
  // An Other picked but empty leaves its question unanswered.
  await db.getByRole("textbox", { name: "Other answer" }).fill("");
  await expect(send).toBeDisabled();
  await db.getByRole("radio", { name: "Postgres" }).check();
  await expect(db.getByRole("radio", { name: "Other" })).not.toBeChecked();
  await db.getByRole("radio", { name: "Other" }).check();
  await db.getByRole("textbox", { name: "Other answer" }).fill("Mongo");
  await expect(db.getByRole("radio", { name: "Postgres" })).not.toBeChecked();

  // The space waits on you while the card is open.
  const space = await (await page.request.get(`/api/spaces/${id}`)).json();
  expect(space.state).toBe("blocked");

  await send.click();
  await expect(card(page)).toHaveCount(0);
  const answer = "Database: Mongo\nExtras: Redis, Search, Kafka";
  await expect(chat(page).locator(".ms-chat-user").last()).toHaveText(answer);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText(
    `answers: ${JSON.stringify({ "Which database?": "Mongo", "Which extras?": "Redis, Search, Kafka" })}`,
  );
  await page.reload();
  await expect(chat(page).locator(".ms-chat-user").last()).toHaveText(answer);
});
