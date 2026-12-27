import { expect, test } from "vitest";
import { Unacked } from "./unacked";

test("a stream is taken up again from any byte the other side doesn't have", () => {
  const stream = new Unacked();
  const text = (from: number) => Buffer.concat(stream.since(from)).toString();
  for (const s of ["abc", "def", "ghi"]) stream.push(Buffer.from(s));
  expect(text(4)).toBe("efghi");
  stream.ack(4);
  expect(stream.size).toBe(6);
  expect(text(4)).toBe("efghi");
  expect(text(9)).toBe("");
  for (const offset of [2, 10, Number.NaN]) expect(() => stream.since(offset)).toThrow(RangeError);
});
