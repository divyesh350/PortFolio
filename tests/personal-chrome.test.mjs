import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { destination } from "../extension/personal-chrome/bridge.mjs";

test("desktop can only open Naukri home and validated search slugs", () => {
  assert.equal(
    destination({ kind: "home", url: "https://example.org" }),
    "https://www.naukri.com/",
  );
  assert.equal(
    destination({ kind: "search", role: "node.js", city: "bangalore" }),
    "https://www.naukri.com/nodejs-jobs-in-bangalore",
  );
  for (const role of [
    "../admin",
    "https://example.org",
    "x?redirect",
    "a%2fb",
    null,
    ["test"],
  ]) {
    assert.throws(() => destination({ kind: "search", role, city: "delhi" }));
  }
  assert.throws(() => destination({ kind: "script" }));
});
test("there are no permanent site grants or content scripts", () => {
  const config = JSON.parse(
    readFileSync(
      new URL("../extension/personal-chrome/manifest.json", import.meta.url),
    ),
  );
  assert.deepEqual(config.permissions, [
    "activeTab",
    "scripting",
    "storage",
    "alarms",
  ]);
  assert.equal(config.host_permissions, undefined);
  assert.equal(config.content_scripts, undefined);
});

test("a paired worker opens one background tab and stops polling on disconnect", async (t) => {
  const calls = [];
  const session = {};
  const listeners = {};
  const opened = [];
  const listener = (name) => ({
    addListener: (fn) => {
      listeners[name] = fn;
    },
  });
  const popup = "chrome-extension://fixture/popup.html";
  const original = globalThis.chrome;
  t.after(() => {
    globalThis.chrome = original;
  });
  globalThis.chrome = {
    runtime: { getURL: () => popup, onMessage: listener("message") },
    storage: {
      session: {
        get: async () => session,
        set: async (v) => Object.assign(session, v),
        remove: async (key) => delete session[key],
      },
    },
    action: { setBadgeText: async () => {} },
    alarms: {
      onAlarm: listener("alarm"),
      create: async () => {},
      clear: async () => {},
    },
    tabs: {
      onRemoved: listener("closed"),
      create: async (data) => opened.push(data),
    },
    scripting: {
      executeScript: async ({ target, args }) => {
        assert.equal(target.tabId, 42);
        const op = args[2];
        calls.push(op);
        if (op === "pair") return [{ result: { device: "a".repeat(64) } }];
        assert.equal(args[1], "a".repeat(64));
        return [
          {
            result:
              op === "poll" ? { task: { kind: "home" } } : { connected: true },
          },
        ];
      },
    },
  };
  await import("../extension/personal-chrome/worker.mjs");
  const send = (type) =>
    new Promise((resolve) =>
      listeners.message({ type, tab: 42 }, { url: popup }, resolve),
    );
  assert.deepEqual(await send("connect"), { ok: true });
  await listeners.alarm({ name: "desktop" });
  assert.deepEqual(opened, [{ url: "https://www.naukri.com/", active: false }]);
  await send("disconnect");
  await listeners.alarm({ name: "desktop" });
  assert.deepEqual(calls, ["pair", "poll", "check", "opened", "disconnect"]);
});
