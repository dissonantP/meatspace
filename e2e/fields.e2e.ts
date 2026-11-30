import { expect, type Page, test } from "@playwright/test";

async function openForm(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  await page.getByRole("button", { name: "Open form dialog", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Space settings");
  return dialog;
}

test("the custom select picks with the keyboard and the mouse", async ({ page }, info) => {
  const dialog = await openForm(page);
  const select = dialog.getByRole("combobox", { name: "Role" });
  const list = page.getByRole("listbox", { name: "Role" });
  await expect(select).toHaveText("builder");

  // Keyboard: Down opens on the current option, Down moves, Enter picks; focus stays on the button.
  await select.focus();
  await page.keyboard.press("ArrowDown");
  await expect(list).toBeVisible();
  await expect(list.getByRole("option", { selected: true })).toHaveText("builder");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(select).toHaveText("reviewer");
  await expect(select).toBeFocused();

  // Esc closes the list and leaves the dialog open.
  await page.keyboard.press(" ");
  await expect(list).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(select).toHaveText("reviewer");

  // Tab closes the list and moves on.
  await page.keyboard.press("ArrowDown");
  await expect(list).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(list).toBeHidden();
  await expect(select).not.toBeFocused();

  // Mouse: click opens it under the button, click an option picks it.
  await select.click();
  await expect(list).toBeVisible();
  const [b, l] = [await select.boundingBox(), await list.boundingBox()];
  expect(l && b && Math.round(l.y) >= Math.round(b.y + b.height - 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("select.png") });
  await list.getByRole("option", { name: "qa" }).click();
  await expect(list).toBeHidden();
  await expect(select).toHaveText("qa");
  await expect(dialog).toBeVisible();

  // A click outside the list closes it without picking or closing the dialog.
  await select.click();
  await dialog.getByRole("heading").click();
  await expect(list).toBeHidden();
  await expect(select).toHaveText("qa");
  await expect(dialog).toBeVisible();
});

test("radio options and the switch toggle, and the switch is bigger on touch", async ({ page }, info) => {
  const dialog = await openForm(page);
  const option = dialog.getByRole("radio", { name: "Never" });
  // Inside the dialog's form too, the dot sits before its text, and the switch before its label.
  for (const control of [option, dialog.getByRole("switch")]) {
    const layout = await control.evaluate((el) => {
      const label = el.parentElement as HTMLElement;
      const r = el.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(label);
      text.setStartAfter(el);
      const t = text.getBoundingClientRect();
      return { before: r.right <= t.left, sameLine: Math.abs(r.y + r.height / 2 - (t.y + t.height / 2)) < r.height };
    });
    expect(layout).toEqual({ before: true, sameLine: true });
  }
  await option.click();
  await expect(option).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "With next message" })).not.toBeChecked();

  const sw = dialog.getByRole("switch", { name: "Never sleep" });
  await expect(sw).not.toBeChecked();
  await dialog.getByText("Never sleep").click();
  await expect(sw).toBeChecked();
  await sw.press(" ");
  await expect(sw).not.toBeChecked();
  await page.screenshot({ path: info.outputPath("fields.png") });

  // A touch screen (the phone project) gets the bigger switch: 1.5 --u tall rather than 1.
  const { height, u, touch } = await sw.evaluate((el) => {
    const probe = el.parentElement?.appendChild(document.createElement("i"));
    if (!probe) throw new Error("no label");
    probe.style.display = "block";
    probe.style.width = "var(--u)";
    const u = probe.getBoundingClientRect().width;
    probe.remove();
    const touch = matchMedia("(pointer: coarse), (max-width: 700px)").matches;
    return { height: el.getBoundingClientRect().height, u, touch };
  });
  expect(touch).toBe(info.project.name === "phone");
  expect(height).toBeCloseTo(touch ? 1.5 * u : u);
});

test("an empty required field is marked and blocks the submit, with nothing else shown", async ({ page }, info) => {
  const dialog = await openForm(page);
  const name = dialog.getByLabel("Name");
  const text = await dialog.textContent();
  await name.fill("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeVisible();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toBeFocused();
  // No message: the dialog's text is what it was.
  expect(await dialog.textContent()).toBe(text);
  const red = await name.evaluate((el) => {
    const probe = el.ownerDocument.body.appendChild(document.createElement("i"));
    probe.className = "ms";
    probe.style.color = "var(--danger)";
    const c = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(el).borderColor === c;
  });
  expect(red).toBe(true);
  await page.screenshot({ path: info.outputPath("invalid.png") });

  // Typing a name clears the mark, and Enter in the field submits.
  await name.fill("meatspace");
  await expect(name).not.toHaveAttribute("aria-invalid");
  await name.press("Enter");
  await expect(dialog).toBeHidden();
});

test("Enter in an empty required field doesn't submit, and Enter in the open select picks rather than submits", async ({
  page,
}) => {
  const dialog = await openForm(page);
  const name = dialog.getByLabel("Name");
  await name.fill("");
  await name.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await name.fill("meatspace");

  const select = dialog.getByRole("combobox", { name: "Role" });
  const list = page.getByRole("listbox", { name: "Role" });
  await select.focus();
  await page.keyboard.press("Enter");
  await expect(list).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(select).toHaveText("assistant");
});

test("on a phone the select, radio options and switch work by tapping", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "touch only");
  const dialog = await openForm(page);
  const select = dialog.getByRole("combobox", { name: "Role" });
  const list = page.getByRole("listbox", { name: "Role" });
  await select.tap();
  await expect(list).toBeVisible();
  await list.getByRole("option", { name: "qa" }).tap();
  await expect(list).toBeHidden();
  await expect(select).toHaveText("qa");
  const option = dialog.getByRole("radio", { name: "Never" });
  await option.tap();
  await expect(option).toBeChecked();
  const sw = dialog.getByRole("switch", { name: "Never sleep" });
  await sw.tap();
  await expect(sw).toBeChecked();
});
