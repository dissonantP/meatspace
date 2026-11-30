import { SystemLoad } from "@meatspace/shared";
import { expect, test } from "vitest";
import { ApiError, errorText } from "./api";

test("a reply that doesn't match its schema reads as one line naming the field", () => {
  const parsed = SystemLoad.safeParse({ cpu: 0.1, cores: 4, memory: { used: 1, total: "lots" } });
  expect(errorText(parsed.error)).toBe("Unexpected reply from the server at memory.total");
});

test("other errors keep their message", () => {
  expect(errorText(new ApiError("Space not found", 404))).toBe("Space not found");
});

test("a reply that's wrong as a whole says so without a field", () => {
  expect(errorText(SystemLoad.safeParse(null).error)).toBe("Unexpected reply from the server");
});
