import { describe, expect, it } from "vitest";
import { describeHeartbeat, describeMonthly, heartbeatCron, heartbeatOf } from "./heartbeat";

describe("heartbeat", () => {
  it("makes a cron from weekdays and a time", () => {
    expect(heartbeatCron({ days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" })).toBe("0 9 * * *");
    expect(heartbeatCron({ days: [5, 1, 3], time: "18:30" })).toBe("30 18 * * 1,3,5");
  });
  it("recognises its own crons and ranges, not others", () => {
    expect(heartbeatOf("0 9 * * 1-5")).toEqual({ days: [1, 2, 3, 4, 5], time: "09:00" });
    expect(heartbeatOf("30 18 * * *")?.days).toHaveLength(7);
    expect(heartbeatOf("0 9 * * 7")?.days).toEqual([0]);
    for (const c of [
      "*/15 * * * *",
      "0 9 1 * *",
      "0 9 * 6 *",
      "0 9,10 * * *",
      "0 9 * * MON",
      "0 0 9 * * *",
      "0 9 * * 5-1",
    ])
      expect(heartbeatOf(c)).toBeUndefined();
  });
  it("round-trips", () => {
    const h = { days: [1, 3], time: "07:05" };
    expect(heartbeatOf(heartbeatCron(h))).toEqual(h);
  });
  it("describes readably", () => {
    expect(describeHeartbeat({ days: [1, 2, 3, 4, 5], time: "09:00" })).toBe("Every weekday at 9:00");
    expect(describeHeartbeat({ days: [0, 1, 2, 3, 4, 5, 6], time: "18:30" })).toBe("Every day at 18:30");
    expect(describeHeartbeat({ days: [1], time: "09:00" })).toBe("Every Monday at 9:00");
    expect(describeHeartbeat({ days: [0, 6], time: "10:00" })).toBe("Every weekend day at 10:00");
    expect(describeHeartbeat({ days: [0, 3, 1], time: "09:00" })).toBe("Every Mon, Wed, Sun at 9:00");
  });
  it("says a monthly cron in words, and no other", () => {
    expect(describeMonthly("0 10 1 * *")).toBe("Monthly on the 1st at 10:00");
    expect(describeMonthly("5 9 22 * *")).toBe("Monthly on the 22nd at 9:05");
    expect(describeMonthly("0 9 13 * *")).toBe("Monthly on the 13th at 9:00");
    for (const c of ["0 9 1 6 *", "0 9 1 * 1", "0 9 32 * *", "*/30 * * * *"])
      expect(describeMonthly(c)).toBeUndefined();
  });
});
