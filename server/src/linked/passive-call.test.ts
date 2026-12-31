import { expect, test, vi } from "vitest";
import { Others } from "./others";

/** A link to a machine of this one's, which may be asleep. */
function others(asleep: boolean) {
  const wake = vi.fn();
  const fetch = vi.fn(async () => new Response("{}"));
  const link = { id: "l1", name: "box", operate: true, way: { kind: "client", machine: "box" } };
  const opts = {
    links: { must: () => link, live: () => true, on: () => {} },
    machines: { wake, fetch, connected: () => !asleep, asleep: () => asleep },
  };
  return { others: new Others(opts as unknown as ConstructorParameters<typeof Others>[0]), wake, fetch };
}

const call = { method: "GET", path: "requests/all" } as const;

test("a read for a page that only lists neither wakes a machine nor keeps it awake", async () => {
  const awake = others(false);
  await awake.others.call("l1", call, undefined, true);
  expect(awake.wake).not.toHaveBeenCalled();
  expect(awake.fetch).toHaveBeenCalledWith("box", "/linked/v1/api", expect.objectContaining({ passive: true }));
  const resting = others(true);
  await expect(resting.others.call("l1", call, undefined, true)).rejects.toThrow("box is asleep");
  expect([resting.wake.mock.calls.length, resting.fetch.mock.calls.length]).toEqual([0, 0]);
});

test("any other call wakes it", async () => {
  const awake = others(false);
  await awake.others.call("l1", call);
  expect(awake.wake).toHaveBeenCalledWith("box");
});
