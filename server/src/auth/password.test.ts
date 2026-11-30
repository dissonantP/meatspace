import { expect, test } from "vitest";
import { hashPassword, PasswordHash, verifyPassword } from "./password";

test("verifies the right password and refuses a wrong one", async () => {
  const stored = await hashPassword("secret");
  expect(await verifyPassword("secret", stored)).toBe(true);
  expect(await verifyPassword("Secret", stored)).toBe(false);
});

test("salts each hash", async () => {
  const [a, b] = await Promise.all([hashPassword("secret"), hashPassword("secret")]);
  expect(a.salt).not.toBe(b.salt);
  expect(a.hash).not.toBe(b.hash);
});

test("an empty stored hash is invalid", () => {
  expect(PasswordHash.safeParse({ salt: "", hash: "" }).success).toBe(false);
});
