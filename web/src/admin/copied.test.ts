import { HIDDEN_NAME, SECRET_NAMED, type SharedItem, type TakenItem } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { amount, copiedCount, hasItem, headline, standing, takenTally, tally } from "./copied";
import { type Machine, okChoice, onMachine } from "./sharing";

const item = (name: string, more: Partial<SharedItem> = {}): SharedItem => ({
  id: `skills:${name}`,
  type: "skills",
  name,
  off: [],
  own: [],
  ...more,
});
const machine = (more: Partial<Machine> = {}): Machine => ({
  name: "box",
  connected: true,
  sharedInstructions: true,
  sharedCode: true,
  state: { at: "2026-01-01T10:00:00.000Z" },
  ...more,
});

describe("what a machine has", () => {
  it("is what was sent to it, not the boxes alone", () => {
    const items = [item("a"), item("b", { off: ["box"] }), item("c", { waiting: "new" })];
    expect(items.map((i) => hasItem(i, machine()))).toEqual([true, false, false]);
    expect(hasItem(item("a"), machine({ state: undefined }))).toBe(false);
    expect(hasItem(item("a"), machine({ sharedInstructions: false }))).toBe(false);
    expect(hasItem(item("a"), machine({ sharedInstructions: undefined }))).toBe(false);
  });

  it("counts a changed one that waits as there", () => {
    expect(hasItem(item("a", { waiting: "changed" }), machine())).toBe(true);
  });

  it("leaves out what's held back or its own, and says so", () => {
    const state = { at: "2026-01-01T10:00:00.000Z", left: [{ path: "skills/a/key.md", why: "a secret" }] };
    const items = [item("a"), item("b", { own: ["box"] }), item("c")];
    const { has, of, notes } = tally(items, machine({ state }));
    expect([has, of]).toEqual([1, 3]);
    expect(notes).toEqual(["1 held back", "1 keeps its own version"]);
    expect(amount(has, of)).toBe("Everything except 2");
  });

  it("says everything or nothing", () => {
    expect(amount(3, 3)).toBe("Everything");
    expect(amount(0, 3)).toBe("Nothing");
    expect(amount(0, 0)).toBe("Nothing");
  });

  it("says when the machine is away or off", () => {
    expect(standing(machine())).toEqual([]);
    expect(standing(machine({ connected: false, state: undefined }))).toEqual(["Away, nothing sent yet"]);
    expect(standing(machine({ connected: false }))[0]).toContain("later changes go when it's back");
    expect(headline([item("a")], machine({ sharedInstructions: false }))).toBe("Nothing is sent now");
    expect(standing(machine({ sharedInstructions: false }))[0]).toContain("what it got before stays");
    expect(standing(machine({ sharedCode: false }))).toEqual(["Hooks and workflows are off there"]);
    expect(standing(machine({ sharedInstructions: undefined }))).toEqual(["Its client needs an update"]);
  });

  it("says a failed send, and claims nothing by it", () => {
    const failed = machine({ state: { at: "2026-01-01T10:00:00.000Z", error: "no room" } });
    expect(standing(failed)).toEqual(["Couldn't send: no room"]);
    expect(headline([item("a")], failed)).toBe("Not up to date");
  });

  it("says what's picked where nothing has got there", () => {
    const items = [item("a"), item("b")];
    expect(copiedCount(items, machine())).toBe("2 of 2 copied");
    expect(copiedCount(items, machine({ state: undefined }))).toBe("2 picked, none copied yet");
    expect(copiedCount(items, machine({ sharedInstructions: false }))).toBe("2 picked, none being sent");
  });

  it("names the file that's held back, and why", () => {
    const why = (path: string, reason = SECRET_NAMED) =>
      onMachine(item("a"), machine({ state: { left: [{ path, why: reason }] } }))?.why;
    expect(why("skills/a/api-token.md")).toBe("Not copied: api-token.md: its name suggests it holds a secret");
    expect(why("skills/a/.env", HIDDEN_NAME)).toBe("Not copied: .env is a hidden file");
  });

  it("says a broken hook is there only when it is", () => {
    const hooked = item("a", { type: "hooks" });
    const state = (broken: string) => ({ at: "2026-01-01T10:00:00.000Z", hooks: [{ name: "a", broken }] });
    expect(onMachine(hooked, machine({ state: state("no shell") }))?.why).toBe("Copied, but can't run there: no shell");
    expect(hasItem(hooked, machine({ state: state("no shell") }))).toBe(true);
    expect(hasItem(hooked, machine({ state: state("its hooks.json isn't there") }))).toBe(false);
  });

  it("leaves a new one that waits out of what's copied from a link", () => {
    const taken = (name: string, more: Partial<TakenItem>): TakenItem => ({
      id: name,
      type: "skills",
      name,
      state: "following",
      ...more,
    });
    const items = [
      taken("a", {}),
      taken("b", { state: "waiting", waiting: "new" }),
      taken("c", { state: "waiting", waiting: "changed" }),
      taken("d", { state: "offered" }),
    ];
    expect(takenTally(items)).toEqual({ has: 2, of: 4, waiting: 2 });
  });
});

it("names a choice of what needs an OK only where the types match it exactly, else the types", () => {
  const all = { instructions: true, skills: true, roles: true, styles: true, workflows: true, hooks: true };
  expect(okChoice({}).value).toBe("code");
  expect(okChoice(all).value).toBe("all");
  expect(okChoice({ workflows: false, hooks: false }).value).toBe("none");
  expect(okChoice({ skills: true })).toMatchObject({ value: "some", some: "Some types: Skills, Workflows, Hooks" });
  expect(okChoice({ workflows: false }).value).toBe("some");
});
