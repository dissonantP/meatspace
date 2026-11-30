import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keyLength: number) => Promise<Buffer>;

/** A scrypt hash with its random salt, both base64. */
export const PasswordHash = z.object({ salt: z.string().min(1), hash: z.string().min(1) });
export type PasswordHash = z.infer<typeof PasswordHash>;

export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return { salt: salt.toString("base64"), hash: hash.toString("base64") };
}

/** Compares in constant time. */
export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  const expected = Buffer.from(stored.hash, "base64");
  const actual = await scryptAsync(password, Buffer.from(stored.salt, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}
