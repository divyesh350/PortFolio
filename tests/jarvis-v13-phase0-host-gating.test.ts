import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";

test("JARVIS v13 Phase 0 host-gating returns 404 on PUBLIC_HOST for app and hq routes", async () => {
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

test("JARVIS v13 Phase 0 host-gating returns 404 on APP_HOST for hq-only routes", async () => {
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

test("JARVIS v13 Phase 0 host-gating returns 404 on HQ_HOST for tenant-only and public-profile routes", async () => {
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

test("JARVIS v13 Owner HQ redirects tenant /admin routes to APP_HOST", async () => {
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
