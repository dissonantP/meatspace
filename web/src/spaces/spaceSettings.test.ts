import { expect, test } from "vitest";
import { hearingOf } from "./hearing";
import { changesFrom, type SettingsDraft, validDraft } from "./spaceSettings";

const saved: SettingsDraft = {
  name: "A",
  agentCli: "claude",
  role: "builder",
  host: "local",
  folder: { kind: "auto", path: "/spaces/a-1" },
  permissionMode: "auto",
  model: "",
  description: "",
  preamble: "",
  hear: "with-next-message",
  schedule: "",
  turns: "",
};

test("a save sends only what changed, with no role or model as null", () => {
  expect(changesFrom(saved, saved)).toEqual({});
  expect(changesFrom({ ...saved, name: " B ", role: "", model: "opus" }, saved)).toEqual({
    name: "B",
    settings: { role: null, model: "opus" },
  });
  expect(changesFrom({ ...saved, host: "far", folder: { kind: "auto" } }, saved)).toEqual({
    settings: { host: "far", folder: { kind: "auto" } },
  });
  expect(changesFrom({ ...saved, folder: { kind: "existing", path: "/p" } }, saved)).toEqual({
    settings: { folder: { kind: "existing", path: "/p" } },
  });
});

test("a description is sent trimmed, and clearing it sends null", () => {
  expect(changesFrom({ ...saved, description: " Ships the app. " }, saved)).toEqual({
    settings: { description: "Ships the app." },
  });
  expect(changesFrom({ ...saved, description: " " }, { ...saved, description: "Ships the app." })).toEqual({
    settings: { description: null },
  });
});

test("hear about subspaces needs a valid schedule or a whole number of turns", () => {
  expect(hearingOf({ ...saved, hear: "after-turns", turns: "2" })).toEqual({ mode: "after-turns", turns: 2 });
  for (const turns of ["", "0", "1.5"]) expect(validDraft({ ...saved, hear: "after-turns", turns })).toBe(false);
  expect(validDraft({ ...saved, hear: "schedule", schedule: "nope" })).toBe(false);
  expect(changesFrom({ ...saved, hear: "schedule", schedule: "0 9 * * *" }, saved)).toEqual({
    settings: { hearAboutSubspaces: { mode: "schedule", schedule: "0 9 * * *" } },
  });
  expect(validDraft({ ...saved, name: " " })).toBe(false);
});

test("the site folder is sent once it changes, and must be a folder in the space's folder", () => {
  const withSite = { ...saved, siteFolder: "site" };
  expect(changesFrom(withSite, withSite)).toEqual({});
  expect(changesFrom({ ...withSite, siteFolder: "web/site" }, withSite)).toEqual({
    settings: { siteFolder: "web/site" },
  });
  expect(validDraft({ ...withSite, siteFolder: "../out" })).toBe(false);
  expect(validDraft({ ...withSite, siteFolder: "" })).toBe(false);
});

test("a preamble is sent trimmed, and clearing it sends null", () => {
  expect(changesFrom({ ...saved, preamble: " Context. " }, saved)).toEqual({ settings: { preamble: "Context." } });
  expect(changesFrom({ ...saved, preamble: "" }, { ...saved, preamble: "Context." })).toEqual({
    settings: { preamble: null },
  });
});
