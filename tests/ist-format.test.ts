/**
 * @file ist-format.test.ts
 * @description Unit tests verifying deterministic IST date/time, Indian number grouping,
 *              and hydration-safe proposal expiry formatting across UTC and browser contexts.
 *
 * @author Divyesh
 * @created 2026-11-26
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatIstDate,
  formatIstDateTime,
  formatIstDateTimeShort,
  formatIstTime,
  formatNumberIN,
  formatProposalExpiryHint,
} from "@/lib/ist-format";

describe("Deterministic IST & Indian formatting helpers", () => {
  it("formats UTC timestamps consistently in IST across midnight boundaries", () => {
    const lateUtc = new Date("2026-11-26T19:05:00.000Z"); // 27 Nov 2026, 00:35 AM IST
    assert.equal(formatIstTime(lateUtc), "12:35 AM");
    assert.equal(formatIstDate(lateUtc), "27 Nov 2026");
    assert.equal(formatIstDateTime(lateUtc), "27 Nov 2026, 12:35 AM IST");
    assert.equal(formatIstDateTimeShort(lateUtc), "27 Nov, 12:35 AM IST");

    const eveningUtc = "2026-09-04T16:05:00.000Z"; // 4 Sep 2026, 09:35 PM IST
    assert.equal(formatIstTime(eveningUtc), "09:35 PM");
    assert.equal(formatIstDate(eveningUtc), "4 Sep 2026");
  });

  it("formats Indian grouped integers deterministically without Intl drift", () => {
    assert.equal(formatNumberIN(0), "0");
    assert.equal(formatNumberIN(999), "999");
    assert.equal(formatNumberIN(1000), "1,000");
    assert.equal(formatNumberIN(100000), "1,00,000");
    assert.equal(formatNumberIN(12345678), "1,23,45,678");
  });

  it("renders deterministic SSR text before mount and relative hours after mount", () => {
    const expiresAt = "2026-11-26T18:30:00.000Z"; // 27 Nov 2026, 12:00 AM IST
    assert.equal(
      formatProposalExpiryHint(expiresAt, null),
      "Until 12:00 AM IST",
    );

    const threeHoursEarlier = new Date("2026-11-26T15:30:00.000Z").getTime();
    assert.equal(
      formatProposalExpiryHint(expiresAt, threeHoursEarlier),
      "3h left",
    );

    const pastMs = new Date("2026-11-26T19:00:00.000Z").getTime();
    assert.equal(formatProposalExpiryHint(expiresAt, pastMs), "Expiring");
  });
});
