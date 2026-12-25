/**
 * Wave 0 §3.1: local Redis fallback must match docker-compose.local.yml (6380).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

describe("dev-local Redis fallback", () => {
  it("rewrites missing or docker-host Redis URLs to loopback port 6380", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "scripts/dev-local.mjs"),
      "utf8",
    );
    const fallback = source.slice(source.indexOf("function backendRedisUrl"));
    assert.match(
      fallback,
      /if \(!configured\) return "redis:\/\/127\.0\.0\.1:6380\/0"/,
    );
    assert.match(
      fallback,
      /hostname === "redis"[\s\S]*return "redis:\/\/127\.0\.0\.1:6380\/0"/,
    );
    assert.doesNotMatch(fallback, /6379/);
  });
});
