import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../../src/proxy";

for (const [host, path, expected] of [
  ["portfolio.test", "/", null],
  ["assistant.test", "/", "/login"],
  ["assistant.test", "/admin", "/login"],
  ["portfolio.test", "/admin", "/admin/login"],
  ["portfolio.test", "/chat", "/login"],
  ["assistant.test", "/today", "/login"],
  ["assistant.test", "/tasks", "/login"],
  ["assistant.test", "/agents", "/login"],
  ["assistant.test", "/career", "/login"],
  ["assistant.test", "/mail", "/login"],
  ["assistant.test", "/brain", "/login"],
  ["assistant.test", "/skills", "/login"],
  ["assistant.test", "/artifacts", "/login"],
  ["assistant.test", "/life-os", "/login"],
  ["assistant.test", "/obsidian", "/login"],
  ["assistant.test", "/browser", "/login"],
  ["assistant.test", "/recruiter", "/login"],
  ["assistant.test", "/settings", "/login"],
] as const) {
  test(host + path, async (t) => {
    const old = process.env.JARVIS_HOST;
    t.after(() => {
      if (old === undefined) delete process.env.JARVIS_HOST;
      else process.env.JARVIS_HOST = old;
    });
    process.env.JARVIS_HOST = "assistant.test";
    const res = await proxy(
      new NextRequest("https://" + host + path, {
        headers: { host, cookie: "portfolio_admin_session=invalid" },
      }),
    );
    assert.equal(
      res.headers.get("location"),
      expected ? "https://" + host + expected : null,
    );
    assert.equal(res.status, expected ? 307 : 200);
  });
}
