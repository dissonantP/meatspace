import { expect, test } from "vitest";
import { picked } from "./draft";

const options = ["Cloud storage", "Our server"];

test("picking fills the box, switches between options and takes the pick back", () => {
  expect(picked("", "Cloud storage", options)).toBe("Cloud storage");
  expect(picked("Cloud storage", "Our server", options)).toBe("Our server");
  expect(picked("Our server", "Our server", options)).toBe("");
});

test("what was already written stays", () => {
  expect(picked("Also check the price.", "Cloud storage", options)).toBe("Also check the price.\nCloud storage");
  expect(picked("Also check the price.\nCloud storage", "Cloud storage", options)).toBe("Also check the price.");
});
