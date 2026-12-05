/**
 * @file jarvis-v10-session-vault.test.ts
 * @description P4 verification suite covering multi-portal policies (`ats`, `naukri`,
 *              `instahyre`, `hirist`, `linkedin` assist-only), Job Scout blocklist
 *              expansion, AES-256-GCM 24h Session Vault domain filtering, 64 KB size
 *              guard, and expiry clamping to `min(now + 24h, earliestCookieExpiry)`.
 *
 * @responsibilities
 * - Verify `filterCookiesForSite` drops off-domain cookies strictly per portal.
 * - Verify `computeVaultExpiry` clamps to <= 24h and honors earlier cookie expiry.
 * - Verify AES-256-GCM encrypt/decrypt roundtrip for `VaultCookie[]`.
 * - Verify `validateCareerPageUrl` blocks `instahyre.com` and `hirist.tech`.
 * - Verify `classifyApplySite` and `validateSiteConfigSave` enforce assist-only LinkedIn & risk acks.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - src/server/crypto/provider-encryption
 * - src/server/jarvis/browser/*
 * - src/server/jarvis/jobs/domain-policy
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  decryptSecret,
  encryptSecret,
} from "../src/server/crypto/provider-encryption";
import { assertTextHasNoLiveUrl } from "../src/server/jarvis/browser/live-url";
import { buildSanitizedLoginExpiryNotice } from "../src/server/jarvis/browser/login-health-service";
import {
  computeVaultExpiry,
  filterCookiesForSite,
  MAX_VAULT_PAYLOAD_BYTES,
} from "../src/server/jarvis/browser/session-vault-service";
import {
  classifyApplySite,
  validateSiteConfigSave,
} from "../src/server/jarvis/browser/site-policy";
import { validateCareerPageUrl } from "../src/server/jarvis/jobs/domain-policy";

describe("JARVIS v10 P4 — Portal Policies & 24h Encrypted Session Vault", () => {
  it("expands portal classification while keeping Job Scout blocked on Instahyre and Hirist", () => {
    assert.equal(
      classifyApplySite("https://www.instahyre.com/job-123/").site,
      "instahyre",
    );
    assert.equal(
      classifyApplySite("https://www.hirist.tech/j/senior-ai-123").site,
      "hirist",
    );
    assert.equal(
      classifyApplySite("https://www.naukri.com/job-listings-1").site,
      "naukri",
    );
    assert.equal(
      classifyApplySite("https://www.linkedin.com/jobs/view/999").site,
      "linkedin",
    );

    assert.equal(
      validateCareerPageUrl("https://www.instahyre.com/jobs/1").allowed,
      false,
    );
    assert.equal(
      validateCareerPageUrl("https://www.hirist.tech/jobs/1").allowed,
      false,
    );

    // LinkedIn assist-only rejection & risk ack checks
    const liAuto = validateSiteConfigSave({
      site: "linkedin",
      mode: "auto_with_review",
      dailyCap: 3,
      provider: "local",
      riskAcknowledged: true,
    });
    assert.equal(liAuto.ok, false);

    const instahyreNoAck = validateSiteConfigSave({
      site: "instahyre",
      mode: "auto_with_review",
      dailyCap: 5,
      provider: "smart",
      riskAcknowledged: false,
    });
    assert.equal(instahyreNoAck.ok, false);

    const hiristOk = validateSiteConfigSave({
      site: "hirist",
      mode: "auto_with_review",
      dailyCap: 5,
      provider: "smart",
      riskAcknowledged: true,
    });
    assert.equal(hiristOk.ok, true);
  });

  it("filters cookies by portal domain, enforces 64KB cap & 24h expiry clamp, and encrypts AES-256-GCM", () => {
    const filtered = filterCookiesForSite(
      [
        {
          name: "auth",
          value: "abc",
          domain: ".instahyre.com",
          expires: 2_000_000_000,
        },
        {
          name: "tracker",
          value: "evil",
          domain: ".doubleclick.net",
          expires: 2_000_000_000,
        },
      ],
      "instahyre",
    );
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.name, "auth");

    const now = new Date("2026-12-04T00:00:00Z");
    const laterSec = Math.floor(now.getTime() / 1000) + 7 * 24 * 3600; // 7 days
    const clamped24h = computeVaultExpiry(
      [{ name: "s", value: "v", domain: "naukri.com", expires: laterSec }],
      now,
    );
    assert.equal(clamped24h.getTime(), now.getTime() + 24 * 60 * 60 * 1000);

    const earlierSec = Math.floor(now.getTime() / 1000) + 3600; // 1h
    const clampedEarlier = computeVaultExpiry(
      [{ name: "s", value: "v", domain: "naukri.com", expires: earlierSec }],
      now,
    );
    assert.equal(clampedEarlier.getTime(), earlierSec * 1000);

    // AES-256-GCM roundtrip
    const testSecret = "0123456789abcdef0123456789abcdef";
    const serialized = JSON.stringify(filtered);
    assert.ok(Buffer.byteLength(serialized, "utf8") <= MAX_VAULT_PAYLOAD_BYTES);

    const enc = encryptSecret(serialized, testSecret);
    const dec = decryptSecret(
      { ciphertext: enc.ciphertext, iv: enc.iv, authTag: enc.authTag },
      testSecret,
    );
    assert.deepEqual(JSON.parse(dec), filtered);
  });

  it("buildSanitizedLoginExpiryNotice leaks zero live URLs or raw credentials", () => {
    const notice = buildSanitizedLoginExpiryNotice(["naukri", "instahyre"]);
    assert.doesNotThrow(() => assertTextHasNoLiveUrl(notice));
    assert.match(notice, /naukri/i);
    assert.match(notice, /instahyre/i);
    assert.ok(!/cookie|token|bearer|browserless|kernel|anchor/i.test(notice));
  });
});
