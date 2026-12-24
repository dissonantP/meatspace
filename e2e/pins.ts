import { expect, type Page } from "@playwright/test";

/** Pins a space's tab through the API, as its pin button does. */
export async function pin(page: Page, space: string, tab = "chat") {
  expect((await page.request.put(`/api/settings/pins/${space}/${tab}`)).ok()).toBe(true);
}

/** Pins are the server's: a test that makes any removes them all, so none are left to the tests after it. */
export async function unpinAll(page: Page) {
  const { pins } = (await (await page.request.get("/api/settings/pins")).json()) as {
    pins: { space: string; tab: string }[];
  };
  for (const { space, tab } of pins) await page.request.delete(`/api/settings/pins/${space}/${tab}`);
}

export const pinRow = (page: Page) => page.getByRole("navigation", { name: "Pinned" });
