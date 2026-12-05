import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

const KEY_LENGTH = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer;
  return `${salt}:${derivedKey.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const [salt, keyHex] = storedHash.split(":");

  if (!salt || !keyHex) {
    return false;
  }

  const derivedKey = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer;
  const storedKey = Buffer.from(keyHex, "hex");

  if (storedKey.length !== derivedKey.length) {
    return false;
  }

  return timingSafeEqual(storedKey, derivedKey);
}

// Deterministic dummy hash used to equalize scrypt work when an account is missing.
const DUMMY_SALT = "000102030405060708090a0b0c0d0e0f";

/**
 * Verifies password against stored hash while executing equivalent scrypt work
 * even when `storedHash` is absent (blocks email enumeration via response timing).
 */
export async function verifyPasswordConstantTime(
  password: string,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (!storedHash) {
    await scryptAsync(password, DUMMY_SALT, KEY_LENGTH).catch(() => null);
    return false;
  }
  return verifyPassword(password, storedHash);
}
