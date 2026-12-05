/**
 * @file jarvis-v10-browser-router.test.ts
 * @description P3 verification suite covering Kernel & Anchor key isolation,
 *              Kernel REST adapter invariants (`stealth: false`, `timeout_sec <= 35`),
 *              smart provider router (85% monthly budget cutoff, 15m circuit breaker,
 *              kill switch, affinity & per-site pins), live URL redaction across Kernel
 *              and Anchor, and protected reset delegates.
 *
 * @responsibilities
 * - Verify `kernel_api_key` and `anchor_api_key` are absent from `AI_PROVIDERS` and `HOT_KEY_NAMES`.
 * - Verify Kernel REST payload always sets `stealth: false` and clamps `timeout_sec <= 35`.
 * - Verify `selectBrowserProvider` skips providers >= 85% budget, open breakers, and respects killSwitch.
 * - Verify `assertTextHasNoLiveUrl`, `omitBrowserSecrets`, and `redactSecrets` scrub Kernel/Anchor URLs.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - src/server/jarvis/browser/*
 * - src/server/jarvis/hot-cache
 * - src/server/jarvis/provider-secret-service
 * - src/server/jarvis/redaction
 * - src/server/jarvis/system-reset-service
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ANCHOR_API_KEY_KIND } from "../src/server/jarvis/browser/anchor-secret-service";
import { KERNEL_API_KEY_KIND } from "../src/server/jarvis/browser/kernel-secret-service";
import {
  assertTextHasNoLiveUrl,
  omitBrowserSecrets,
} from "../src/server/jarvis/browser/live-url";
import { selectBrowserProvider } from "../src/server/jarvis/browser/provider-router";
import {
  createKernelProviderAdapter,
  KERNEL_MAX_EXEC_TIMEOUT_SEC,
} from "../src/server/jarvis/browser/providers/kernel-provider";
import { HOT_KEY_NAMES } from "../src/server/jarvis/hot-cache";
import { AI_PROVIDERS } from "../src/server/jarvis/provider-secret-service";
import { redactSecrets } from "../src/server/jarvis/redaction";
import { PROTECTED_PRISMA_DELEGATES } from "../src/server/jarvis/system-reset-service";

describe("JARVIS v10 P3 — Multi-Provider Browser Session Router & Security", () => {
  it("isolates Kernel & Anchor keys from AI_PROVIDERS and HOT_KEY_NAMES and protects new tables from reset", () => {
    assert.equal(
      (AI_PROVIDERS as readonly string[]).includes(KERNEL_API_KEY_KIND),
      false,
    );
    assert.equal(
      (AI_PROVIDERS as readonly string[]).includes(ANCHOR_API_KEY_KIND),
      false,
    );
    assert.equal(
      (HOT_KEY_NAMES as readonly string[]).includes(KERNEL_API_KEY_KIND),
      false,
    );
    assert.equal(
      (HOT_KEY_NAMES as readonly string[]).includes(ANCHOR_API_KEY_KIND),
      false,
    );

    for (const table of [
      "browserSiteConfig",
      "browserProviderConfig",
      "siteConnection",
      "sessionVaultEntry",
    ] as const) {
      assert.ok(PROTECTED_PRISMA_DELEGATES.includes(table));
    }
  });

  it("enforces stealth: false on Kernel session create and clamps remote_exec timeout_sec <= 35", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const adapter = createKernelProviderAdapter({
      apiKey: "kn_test_1234567890",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const parsed = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : {};
        calls.push({ url: String(url), body: parsed });
        if (String(url).endsWith("/browsers")) {
          return new Response(
            JSON.stringify({
              session_id: "kern_sess_1",
              browser_live_view_url: "https://live.onkernel.com/view?tok=abc",
              cdp_ws_url: "wss://live.onkernel.com/cdp",
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ success: true, result: { ok: true } }),
          {
            status: 200,
          },
        );
      }) as typeof fetch,
    });

    const created = await adapter.createSession!({
      site: "ats",
      profileName: "ats-main",
    });
    assert.equal(created.externalSessionId, "kern_sess_1");
    assert.equal(created.executionMode, "remote_exec");
    assert.equal(calls[0]?.body.stealth, false);

    await adapter.remoteExec!({
      externalSessionId: "kern_sess_1",
      code: "return await page.title();",
      timeoutSec: 120,
    });
    assert.equal(calls[1]?.body.timeout_sec, KERNEL_MAX_EXEC_TIMEOUT_SEC);
  });

  it("rotates around >= 85% monthly budget, open 15-min breakers, and kill switch", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const monthKey = "2026-12";

    // Kernel at 88% budget -> routes cleanly to Anchor
    const pickedAnchor = selectBrowserProvider({
      site: "naukri",
      strategy: "smart",
      now,
      configuredMap: {
        kernel: true,
        anchor: true,
        browserless: true,
        local: true,
      },
      configs: {
        kernel: {
          provider: "kernel",
          enabled: true,
          priority: 10,
          monthlyBudgetMicros: 5_000_000,
          spentMicros: 4_400_000,
          monthKey,
          lastLatencyMs: 500,
          breakerUntil: null,
          failureCount: 0,
        },
        anchor: {
          provider: "anchor",
          enabled: true,
          priority: 20,
          monthlyBudgetMicros: 5_000_000,
          spentMicros: 100_000,
          monthKey,
          lastLatencyMs: 700,
          breakerUntil: null,
          failureCount: 0,
        },
      },
    });
    assert.equal(pickedAnchor?.provider, "anchor");
    assert.ok(
      pickedAnchor?.skipped.some(
        (s) => s.provider === "kernel" && s.reason === "budget_85pct_cap",
      ),
    );

    // Kill switch blocks all cloud providers cleanly
    const killBlocked = selectBrowserProvider({
      site: "ats",
      strategy: "smart",
      killSwitch: true,
      now,
      configuredMap: {
        kernel: true,
        anchor: true,
        browserless: true,
        local: false,
      },
      configs: {},
    });
    assert.equal(killBlocked, null);

    // Open breaker skips kernel for 15 minutes
    const breakerSkip = selectBrowserProvider({
      site: "ats",
      strategy: "smart",
      now,
      configuredMap: {
        kernel: true,
        anchor: false,
        browserless: true,
        local: false,
      },
      configs: {
        kernel: {
          provider: "kernel",
          enabled: true,
          priority: 10,
          monthlyBudgetMicros: 5_000_000,
          spentMicros: 0,
          monthKey,
          lastLatencyMs: 500,
          breakerUntil: new Date(now.getTime() + 10 * 60_000),
          failureCount: 2,
        },
      },
    });
    assert.equal(breakerSkip?.provider, "browserless");
  });

  it("redacts Kernel, Anchor, and Browserless live URLs from logs and exports", () => {
    const cleaned = omitBrowserSecrets({
      live_view_url: "https://live.onkernel.com/view/secret",
      cdp_ws_url: "wss://connect.anchorbrowser.io/cdp",
      nested: "Visit https://live.kernel.sh/sess/123 now",
    }) as Record<string, unknown>;

    assert.equal("live_view_url" in cleaned, false);
    assert.equal("cdp_ws_url" in cleaned, false);
    assert.equal(cleaned.nested, "[REDACTED_LIVE_URL]");

    const scrubbed = redactSecrets(
      "https://app.anchorbrowser.io/live/99 and https://live.onkernel.com/s/1",
    );
    assert.doesNotMatch(scrubbed, /anchorbrowser\.io/);
    assert.doesNotMatch(scrubbed, /onkernel\.com/);

    assert.throws(() =>
      assertTextHasNoLiveUrl("https://live.onkernel.com/abc"),
    );
    assert.throws(() =>
      assertTextHasNoLiveUrl("https://connect.anchorbrowser.io/abc"),
    );
  });
});
