/**
 * @file BillingPanel.tsx
 * @description Monochrome SaaS Plan & Quota Metering panel for /admin/settings#billing.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { CreditCard, Gauge, Loader2, ShieldCheck, Zap } from "lucide-react";

interface BillingStatus {
  tenantId: string;
  slug: string;
  planTier: string;
  billingStatus: string;
  aiKeyMode: string;
  browserMinutesUsed: number;
  browserMinutesCap: number;
  saasMode: boolean;
}

export function BillingPanel() {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/billing/status", { cache: "no-store" });
      if (res.ok) {
        setStatus((await res.json()) as BillingStatus);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function startCheckout(
    planTier: "pro" | "ultra" | "overflow_9",
    provider: "stripe" | "razorpay",
  ) {
    setBusyPlan(`${provider}:${planTier}`);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          planTier,
          successUrl: `${window.location.origin}/admin/settings?billing=success`,
          cancelUrl: `${window.location.origin}/admin/settings?billing=canceled`,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        detail?: string;
        error?: string;
        orderId?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.detail ?? data.error ?? "Checkout unavailable.");
        return;
      }
      if (data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
      } else if (data.orderId) {
        setErrorMsg(`Razorpay order ready: ${data.orderId}`);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to start checkout.",
      );
    } finally {
      setBusyPlan(null);
    }
  }

  const cap = status?.browserMinutesCap ?? 0;
  const used = status?.browserMinutesUsed ?? 0;
  const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;

  return (
    <section
      id="billing"
      className="rounded-xl border border-cd-line bg-cd-surface p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-cd-ink-mute text-xs font-medium tracking-widest uppercase">
            SAAS WORKSPACE & BILLING
          </p>
          <h2 className="text-cd-ink mt-1 text-base font-semibold">
            Plan Tier & Browser Quota
          </h2>
        </div>
        {status && (
          <div className="flex items-center gap-2">
            <span className="text-cd-ink inline-flex items-center gap-1.5 rounded-full border border-cd-line bg-cd-surface-2 px-2.5 py-1 text-xs font-medium uppercase">
              <ShieldCheck className="size-3.5" />
              {status.planTier} ({status.billingStatus})
            </span>
          </div>
        )}
      </div>

      {loading ? (
        <div className="text-cd-ink-mute mt-4 flex items-center gap-2 text-xs">
          <Loader2 className="size-3.5 animate-spin" />
          Loading workspace billing state…
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="rounded-lg border border-cd-line bg-cd-surface-2 p-3.5">
            <div className="text-cd-ink-soft flex items-center justify-between text-xs">
              <span className="text-cd-ink inline-flex items-center gap-1.5 font-medium">
                <Gauge className="size-3.5" />
                Isolated Docker Browser Quota
              </span>
              <span>
                {used} / {cap} mins ({pct}%)
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-cd-line">
              <div
                className="bg-cd-ink h-full rounded-full transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-cd-ink-mute mt-2 text-xs">
              Tenant: <code className="text-cd-ink">{status?.slug}</code> · AI
              Mode: <code className="text-cd-ink">{status?.aiKeyMode}</code>
            </p>
          </div>

          {errorMsg && (
            <p className="text-cd-ink rounded-lg border border-cd-line-strong bg-cd-surface-2 px-3 py-2 text-xs">
              {errorMsg}
            </p>
          )}

          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-lg border border-cd-line bg-cd-surface-2 p-3.5">
              <p className="text-cd-ink text-xs font-semibold">
                Pro (BYOK Power)
              </p>
              <p className="text-cd-ink-mute mt-1 text-xs">
                $19/mo · ₹999/mo — Embedded Docker Browser (30 mins/day) & Live
                Voice
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyPlan !== null}
                  onClick={() => void startCheckout("pro", "stripe")}
                  className="bg-cd-ink inline-flex items-center gap-1 rounded-md border border-cd-line-strong px-2.5 py-1 text-xs font-medium text-cd-bg hover:opacity-90 disabled:opacity-50"
                >
                  <CreditCard className="size-3" />
                  Stripe
                </button>
                <button
                  type="button"
                  disabled={busyPlan !== null}
                  onClick={() => void startCheckout("pro", "razorpay")}
                  className="text-cd-ink inline-flex items-center gap-1 rounded-md border border-cd-line bg-cd-surface px-2.5 py-1 text-xs font-medium hover:border-cd-line-strong disabled:opacity-50"
                >
                  UPI / Razorpay
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-cd-line bg-cd-surface-2 p-3.5">
              <p className="text-cd-ink text-xs font-semibold">
                Ultra (Managed Sovereign)
              </p>
              <p className="text-cd-ink-mute mt-1 text-xs">
                $49/mo · ₹2,999/mo — Managed AI Pool, 180 mins/mo Browser &
                Obsidian Vault
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyPlan !== null}
                  onClick={() => void startCheckout("ultra", "stripe")}
                  className="bg-cd-ink inline-flex items-center gap-1 rounded-md border border-cd-line-strong px-2.5 py-1 text-xs font-medium text-cd-bg hover:opacity-90 disabled:opacity-50"
                >
                  <CreditCard className="size-3" />
                  Stripe
                </button>
                <button
                  type="button"
                  disabled={busyPlan !== null}
                  onClick={() => void startCheckout("ultra", "razorpay")}
                  className="text-cd-ink inline-flex items-center gap-1 rounded-md border border-cd-line bg-cd-surface px-2.5 py-1 text-xs font-medium hover:border-cd-line-strong disabled:opacity-50"
                >
                  UPI / Razorpay
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-cd-line bg-cd-surface-2 p-3.5">
              <p className="text-cd-ink text-xs font-semibold">
                Managed Overflow Top-Up
              </p>
              <p className="text-cd-ink-mute mt-1 text-xs">
                $9 · ₹799 one-time — +120 Browser & Managed AI Overflow minutes
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busyPlan !== null}
                  onClick={() => void startCheckout("overflow_9", "stripe")}
                  className="text-cd-ink inline-flex items-center gap-1 rounded-md border border-cd-line bg-cd-surface px-2.5 py-1 text-xs font-medium hover:border-cd-line-strong disabled:opacity-50"
                >
                  <Zap className="size-3" />
                  Add $9 Overflow
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
