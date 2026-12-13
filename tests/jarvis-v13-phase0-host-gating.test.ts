import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";

const MERGED_ENV = {
  PUBLIC_HOST: "divyesh.mezudion.com",
  HQ_HOST: "divyesh.mezudion.com",
  APP_HOST: "jarvis.mezudion.com",
} as const;

const LEGACY_THREE_HOST_ENV = {
  PUBLIC_HOST: "divyesh.mezudion.com",
  HQ_HOST: "hq.mezudion.com",
  APP_HOST: "jarvis.mezudion.com",
} as const;

function withHostEnv<T>(
  env: Record<string, string>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const prior = {
    PUBLIC_HOST: process.env.PUBLIC_HOST,
    HQ_HOST: process.env.HQ_HOST,
    APP_HOST: process.env.APP_HOST,
  };
  Object.assign(process.env, env);
  return Promise.resolve(fn()).finally(() => {
    for (const key of ["PUBLIC_HOST", "HQ_HOST", "APP_HOST"] as const) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
  });
}

test("two-host: divyesh allows owner admin, HQ, and owner API", async () => {
  await withHostEnv(MERGED_ENV, async () => {
    for (const path of ["/admin", "/hq", "/overview", "/api/owner/health"]) {
      const req = new NextRequest(`https://divyesh.mezudion.com${path}`, {
        headers: { host: "divyesh.mezudion.com" },
      });
      const res = await proxy(req);
      assert.notEqual(
        res.status,
        404,
        `Expected ${path} to be allowed on merged owner host`,
      );
    }
  });
});

test("two-host: jarvis returns 404 for HQ-only routes", async () => {
  await withHostEnv(MERGED_ENV, async () => {
    for (const path of [
      "/hq",
      "/overview",
      "/tenants/t1",
      "/api/owner/health",
      "/obsidian",
    ]) {
      const req = new NextRequest(`https://jarvis.mezudion.com${path}`, {
        headers: { host: "jarvis.mezudion.com" },
      });
      const res = await proxy(req);
      assert.equal(res.status, 404, `Expected 404 for ${path} on APP_HOST`);
    }
  });
});

test("legacy three-host: PUBLIC_HOST blocks app and hq routes", async () => {
  await withHostEnv(LEGACY_THREE_HOST_ENV, async () => {
    for (const path of [
      "/admin",
      "/chat",
      "/hq",
      "/overview",
      "/api/owner/health",
    ]) {
      const req = new NextRequest(`https://divyesh.mezudion.com${path}`, {
        headers: { host: "divyesh.mezudion.com" },
      });
      const res = await proxy(req);
      assert.equal(res.status, 404, `Expected 404 for ${path} on PUBLIC_HOST`);
    }
  });
});

test("legacy three-host: dedicated HQ redirects tenant /admin to APP_HOST", async () => {
  await withHostEnv(LEGACY_THREE_HOST_ENV, async () => {
    for (const path of ["/admin", "/admin/chat", "/admin/onboarding"]) {
      const req = new NextRequest(`https://hq.mezudion.com${path}`, {
        headers: { host: "hq.mezudion.com" },
      });
      const res = await proxy(req);
      assert.equal(res.status, 307, `Expected 307 for ${path} on HQ_HOST`);
      assert.equal(
        res.headers.get("location"),
        `https://jarvis.mezudion.com${path}`,
        `Expected redirect to APP_HOST for ${path}`,
      );
    }

    const loginReq = new NextRequest("https://hq.mezudion.com/admin/login", {
      headers: { host: "hq.mezudion.com" },
    });
    const loginRes = await proxy(loginReq);
    assert.notEqual(
      loginRes.status,
      307,
      "/admin/login should remain on HQ for Obsidian forward_auth",
    );
  });
});

test("legacy three-host: HQ returns 404 for tenant-only routes", async () => {
  await withHostEnv(LEGACY_THREE_HOST_ENV, async () => {
    for (const path of [
      "/chat",
      "/workspace/tasks",
      "/u/alice",
      "/api/jarvis/chat",
    ]) {
      const req = new NextRequest(`https://hq.mezudion.com${path}`, {
        headers: { host: "hq.mezudion.com" },
      });
      const res = await proxy(req);
      assert.equal(res.status, 404, `Expected 404 for ${path} on HQ_HOST`);
    }
  });
});
