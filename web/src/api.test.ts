import { SystemLoad } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { ApiError, api, errorText } from "./api";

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

test.each([
  [500, "The server couldn’t do that."],
  [502, "The server didn’t answer."],
])("a %i with no message of its own reads as a plain sentence", async (status, sentence) => {
  vi.stubGlobal("fetch", async () => new Response("Internal Server Error", { status }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(api("/api/spaces")).rejects.toThrow(sentence);
  expect(warn).toHaveBeenCalledWith(`/api/spaces: ${status}`);
  vi.unstubAllGlobals();
  warn.mockRestore();
});
