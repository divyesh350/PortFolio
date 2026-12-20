import { useEffect, useState } from "react";
import {
  ProviderConfig,
  SiteConfig,
  VaultEntry,
  localSite,
} from "./browser-model";

import type { useBrowserData } from "./use-browser-data";
import type { useBrowserState } from "./use-browser-state";
import type { useLiveSession } from "./use-live-session";
export function useSiteAccess({
  setNotice,
  setLiveFrameB64,
  setLiveSteps,
  setLiveStatus,
  setActiveSessionId,
  setActiveTab,
  activeSessionId,
  fetchData,
  setVaultEntries,
}: Pick<
  ReturnType<typeof useBrowserState>,
  | "setNotice"
  | "setActiveSessionId"
  | "setActiveTab"
  | "activeSessionId"
  | "setVaultEntries"
> &
  Pick<
    ReturnType<typeof useLiveSession>,
    "setLiveFrameB64" | "setLiveSteps" | "setLiveStatus"
  > &
  Pick<ReturnType<typeof useBrowserData>, "fetchData">) {
  // Managed sign-in
  const [signInUrl, setSignInUrl] = useState("");
  const [cookieActionBusy, setCookieActionBusy] = useState(false);
  const [now, setNow] = useState(0);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const usable = (v: VaultEntry) =>
    !v.revokedAt && v.cookieCount > 0 && Date.parse(v.expiresAt) > now;

  const openCookieSignIn = async (url: string) => {
    if (!url.trim() || cookieActionBusy) return;
    try {
      const target = new URL(
        url.includes("://") ? url.trim() : "https://" + url.trim(),
      );
      if (
        target.protocol !== "https:" ||
        target.username ||
        target.password ||
        !target.hostname.includes(".")
      )
        throw new Error();
      url = target.href;
    } catch {
      setNotice({
        tone: "bad",
        text: "Enter a public HTTPS site without embedded credentials.",
      });
      return;
    }
    setCookieActionBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/browser/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          sessionKind: "cookie_capture",
        }),
      });
      const data = (await res.json()) as {
        sessionId?: string;
        detail?: string;
      };
      if (!res.ok || !data.sessionId) {
        throw new Error(data.detail || "Could not open the sign-in browser.");
      }
      setLiveFrameB64(null);
      setLiveSteps([]);
      setLiveStatus("queued");
      setActiveSessionId(data.sessionId);
      setActiveTab("live");
      setNotice({
        tone: "ok",
        text: "Sign in inside the live browser, then select Save session.",
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        text:
          error instanceof Error ? error.message : "Could not open sign-in.",
      });
    } finally {
      setCookieActionBusy(false);
    }
  };

  const handleCaptureCookies = async () => {
    if (!activeSessionId || cookieActionBusy) return;
    setCookieActionBusy(true);
    try {
      const res = await fetch(
        `/api/browser/sessions/${activeSessionId}/capture-cookies`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        ok: boolean;
        cookieCount?: number;
        site?: string;
        error?: string;
        detail?: string;
      };
      if (res.ok && data.ok && data.site && (data.cookieCount ?? 0) > 0) {
        setNotice({
          tone: "ok",
          text: `Session saved for ${data.site}. Reopen the site to check sign-in.`,
        });
        await fetchData();
      } else {
        setNotice({
          tone: "bad",
          text:
            data.error ||
            data.detail ||
            "No session saved. Complete sign-in first and try again.",
        });
      }
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not reach the browser to save this session.",
      });
    } finally {
      setCookieActionBusy(false);
    }
  };

  const reloadLivePage = async () => {
    if (!activeSessionId) return;
    try {
      const res = await fetch(
        `/api/browser/sessions/${activeSessionId}/control`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reload", waitForAck: true }),
        },
      );
      const result = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !result.ok) {
        setNotice({ tone: "bad", text: result.error || "Page reload failed." });
      }
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not reach the browser to reload.",
      });
    }
  };

  const handleRevokeVault = async (id: string) => {
    try {
      const res = await fetch("/api/browser/vault/" + encodeURIComponent(id), {
        method: "DELETE",
      });
      if (!res.ok) throw new Error();
      setVaultEntries((rows) => rows.filter((row) => row.id !== id));
      setNotice({
        tone: "ok",
        text: "Saved session disconnected. Close any open tabs separately.",
      });
      await fetchData();
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm disconnection. Refresh and try again.",
      });
    }
  };

  const siteHref = localSite(signInUrl);

  const toggleProvider = async (provider: ProviderConfig) => {
    const res = await fetch(`/api/browser/providers/${provider.provider}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !provider.enabled }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: `Provider '${provider.provider}' ${!provider.enabled ? "enabled" : "disabled"}.`,
      });
      await fetchData();
    }
  };

  const toggleSiteMode = async (cfg: SiteConfig) => {
    const nextMode = cfg.mode === "off" ? "assist" : "off";
    const res = await fetch(
      `/api/browser/sites/${encodeURIComponent(cfg.site)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      },
    );
    if (res.ok) {
      setNotice({ tone: "ok", text: `Site '${cfg.site}' set to ${nextMode}.` });
      await fetchData();
    }
  };
  return {
    now,
    usable,
    reloadLivePage,
    cookieActionBusy,
    handleCaptureCookies,
    openCookieSignIn,
    signInUrl,
    setSignInUrl,
    siteHref,
    handleRevokeVault,
    toggleSiteMode,
    toggleProvider,
  };
}
