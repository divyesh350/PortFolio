import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { resolveTenantAdminOrigin } from "../src/server/auth/plane-hosts";

test("resolveTenantAdminOrigin maps Owner HQ host to APP_HOST", async () => {
  const originalApp = process.env.APP_HOST;
  const originalHq = process.env.HQ_HOST;
  process.env.APP_HOST = "jarvis.mezudion.com";
  process.env.HQ_HOST = "hq.mezudion.com";

  try {
    const req = new NextRequest(
      "https://hq.mezudion.com/api/auth/google/callback?code=x",
      { headers: { host: "hq.mezudion.com" } },
    );
    assert.equal(resolveTenantAdminOrigin(req), "https://jarvis.mezudion.com");

    const appReq = new NextRequest(
      "https://jarvis.mezudion.com/api/auth/google/callback?code=x",
      { headers: { host: "jarvis.mezudion.com" } },
    );
    assert.equal(
      resolveTenantAdminOrigin(appReq),
      "https://jarvis.mezudion.com",
    );
  } finally {
    if (originalApp === undefined) delete process.env.APP_HOST;
    else process.env.APP_HOST = originalApp;
    if (originalHq === undefined) delete process.env.HQ_HOST;
    else process.env.HQ_HOST = originalHq;
  }
});
