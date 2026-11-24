/**
 * @file provider-encryption.ts
 * @description Native AES-256-GCM encryption and decryption utilities for AI provider API keys.
 *              Derives a 32-byte key from AUTH_SECRET without adding external dependencies.
 *
 * @responsibilities
 * - Derive deterministic 32-byte master encryption key from AUTH_SECRET using SHA-256.
 * - Encrypt plaintext API keys using AES-256-GCM with a unique 96-bit IV per encryption.
 * - Authenticate and decrypt ciphertext using the GCM authentication tag.
 * - Compute non-sensitive `lastFour` mask for secure UI display.
 *
 * @dependencies
 * - node:crypto: Native Node.js cryptographic primitives
 *
 * @usedBy
 * - src/server/jarvis/provider-secret-service.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import crypto from "node:crypto";

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
  lastFour: string;
}

/**
 * Derives a 32-byte encryption key from AUTH_SECRET (or an optional override).
 */
export function getDerivedMasterKey(secretOverride?: string): Buffer {
  const authSecret = (secretOverride ?? process.env.AUTH_SECRET)?.trim();
  if (!authSecret || authSecret.length < 32) {
    throw new Error(
      "AUTH_SECRET must be at least 32 characters.",
    );
  }

  return crypto.createHash("sha256").update(authSecret).digest();
}

export const deriveEncryptionKey = getDerivedMasterKey;

/**
 * Encrypts a secret API key string with AES-256-GCM.
 * Returns Base64-encoded ciphertext, IV, auth tag, and masked last four characters.
 */
export function encryptSecret(
  plainText: string,
  secretOverride?: string,
): EncryptedPayload {
  const trimmed = plainText.trim();
  if (!trimmed) {
    throw new Error("Cannot encrypt empty API key.");
  }

  const key = getDerivedMasterKey(secretOverride);
  const iv = crypto.randomBytes(12); // Standard 96-bit IV for AES-GCM
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  let ciphertext = cipher.update(trimmed, "utf8", "base64");
  ciphertext += cipher.final("base64");
  const authTag = cipher.getAuthTag().toString("base64");

  const lastFour = trimmed.length > 4 ? trimmed.slice(-4) : trimmed;

  return {
    ciphertext,
    iv: iv.toString("base64"),
    authTag,
    lastFour,
  };
}

/**
 * Decrypts an AES-256-GCM payload.
 * Throws an error if ciphertext or auth tag has been tampered with or corrupted.
 */
export function decryptSecret(
  payload: {
    ciphertext: string;
    iv: string;
    authTag: string;
  },
  secretOverride?: string,
): string {
  const key = getDerivedMasterKey(secretOverride);
  const iv = Buffer.from(payload.iv, "base64");
  const authTag = Buffer.from(payload.authTag, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(payload.ciphertext, "base64", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}
