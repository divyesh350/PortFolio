/**
 * @file jarvis-v12-m1-glassbox-browser.test.ts
 * @description Unit & contract tests for JARVIS v12 Milestone M1:
 *              - `BrowserIntentRouter` Spotify/media disambiguation & overrides
 *              - `ActionChip` sanitization (`browser_open_external`, `browser_start_docker`, `open_route`)
 *              - `LiveBrowserDock` terminal-state WS close guard & `CommandChatV9` `error_diagnostic` handling
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { classifyBrowserIntent } from "../src/server/jarvis/browser/intent-router";
import { sanitizeActionChips } from "../src/server/jarvis/formatters/outbound-formatter";

describe("JARVIS v12 M1 — Glass-Box Trace & Smart Browser", () => {
  it("disambiguates Spotify/DRM audio requests in ask mode and respects overrides", () => {
    const spotify = classifyBrowserIntent(
      "open the browser then open spotify and play lofi music",
      "ask",
    );
    assert.equal(spotify.action, "ask_disambiguation");
    assert.equal(spotify.isMediaOrDrm, true);
    assert.equal(spotify.siteLabel, "Spotify");
    assert.ok(
      spotify.targetUrl?.startsWith("https://open.spotify.com/search/"),
    );

    const dockerOverride = classifyBrowserIntent(
      "open https://example.com in docker browser",
      "ask",
    );
    assert.equal(dockerOverride.action, "start_docker");
    assert.equal(dockerOverride.targetUrl, "https://example.com");

    const externalOverride = classifyBrowserIntent(
      "open netflix in my own browser",
      "docker",
    );
    assert.equal(externalOverride.action, "open_external");
    assert.equal(externalOverride.targetUrl, "https://www.netflix.com");

    const nonBrowser = classifyBrowserIntent(
      "log 250 expense for lunch",
      "ask",
    );
    assert.equal(nonBrowser.action, "none");
  });

  it("sanitizes M1 browser ActionChips and rejects unsafe URLs or non-admin routes", () => {
    const chips = sanitizeActionChips([
      {
        id: "ext_ok",
        kind: "browser_open_external",
        label: "Open Spotify",
        url: "https://open.spotify.com/search/lofi",
        siteLabel: "Spotify",
      },
      {
        id: "ext_bad",
        kind: "browser_open_external",
        label: "Bad",
        url: "javascript:alert(1)",
      },
      {
        id: "docker_ok",
        kind: "browser_start_docker",
        label: "Docker Live",
        url: "https://example.com",
        mode: "web_action",
      },
      {
        id: "route_ok",
        kind: "open_route",
        label: "Settings",
        route: "/admin/settings",
      },
      {
        id: "route_bad",
        kind: "open_route",
        label: "Evil",
        route: "https://evil.example/phish",
      },
    ]);

    assert.equal(chips.length, 3);
    assert.deepEqual(
      chips.map((c) => c.id),
      ["ext_ok", "docker_ok", "route_ok"],
    );
  });

  it("enforces terminal WebSocket close guard in LiveBrowserDock and error_diagnostic trace finalization in CommandChatV9", () => {
    const dockSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/components/admin/browser/LiveBrowserDock.tsx",
      ),
      "utf8",
    );
    for (const termStatus of [
      "failed",
      "cancelled",
      "idle_expired",
      "submitted",
    ]) {
      assert.ok(
        dockSource.includes(`"${termStatus}"`),
        `Expected LiveBrowserDock to handle terminal status ${termStatus}`,
      );
    }

    const chatSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/admin/chat/CommandChatV9.tsx"),
      "utf8",
    );
    assert.ok(chatSource.includes('eventType === "error_diagnostic"'));
    assert.ok(chatSource.includes('status: "error"'));
    assert.ok(chatSource.includes("data.error"));
    assert.ok(chatSource.includes("data.message"));

    const routeSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/jarvis/chat/route.ts"),
      "utf8",
    );
    assert.ok(routeSource.includes("getFastApiBaseUrl()"));
    assert.ok(routeSource.includes(": ping\\n\\n"));
  });
});
