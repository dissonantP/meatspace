import { describe, expect, it } from "vitest";
import { describeCron } from "./parts";
import { briefingOf, initial, reduce } from "./world";

describe("app-flow world", () => {
  it("ticks each journey when its action happens", () => {
    let s = initial();
    s = reduce(s, { type: "answer", agent: "b027", index: 1, answer: "Drawer" });
    expect(s.done[0]).toBe(true);
    expect(s.agents.find((a) => a.id === "b027")?.msgs[1]?.question?.answer).toBe("Drawer");

    s = reduce(s, { type: "send", agent: "ms-lead", text: "hi" });
    expect(s.done[1]).toBe(false);
    s = reduce(s, { type: "start", id: "new", item: "meatspace", role: "qa" });
    s = reduce(s, { type: "send", agent: "new", text: "hi" });
    expect(s.done[1]).toBe(true);

    s = reduce(s, { type: "doc", id: "ms-overview", body: "x" });
    expect(s.done[3]).toBe(true);
    const lesson = s.tasks.find((t) => t.id === "lesson");
    if (!lesson) throw new Error("no lesson task");
    s = reduce(s, { type: "task", task: { ...lesson, schedule: "30 8 * * *" } });
    expect(s.done[4]).toBe(true);
    expect(s.feed.at(-1)?.text).toBe("You changed Daily lesson.");
  });
  it("keeps an agent with an open question waiting after it replies", () => {
    let s = reduce(initial(), { type: "send", agent: "b027", text: "hi" });
    expect(s.agents.find((a) => a.id === "b027")?.state).toBe("running");
    s = reduce(s, { type: "reply", agent: "b027", text: "On it." });
    expect(s.agents.find((a) => a.id === "b027")?.state).toBe("waiting");
  });
  it("briefs on what came after you last looked, with quiet branches apart", () => {
    const b = briefingOf(initial());
    expect(b.active.map((x) => x.root.id)).toEqual(["repos"]);
    expect(b.active[0]?.quiet.map((i) => i.id)).toEqual(["herdr", "dotfiles", "printer-app"]);
    expect(b.quiet.map((r) => r.id)).toEqual(["initiatives", "todos"]);
    expect(briefingOf(reduce(initial(), { type: "seen" })).active).toEqual([]);
  });
  it("words simple cron schedules", () => {
    expect(describeCron("0 7 * * *")).toBe("Every day at 07:00");
    expect(describeCron("0 3 * * 1")).toBe("Every Mon at 03:00");
    expect(describeCron("*/5 * * * *")).toBe("*/5 * * * *");
  });
});
