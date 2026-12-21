import { Button } from "@/components/ui/button";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function ConnectionsPanel({
  openCookieSignIn,
  signInUrl,
  setSignInUrl,
  cookieActionBusy,
  siteHref,
  vaultEntries,
  now,
  usable,
  handleRevokeVault,
}: BrowserWorkspace) {
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void openCookieSignIn(signInUrl);
        }}
        className="mb-6 space-y-3 rounded-xl border border-cd-line bg-cd-surface/85 p-5"
      >
        <label
          htmlFor="cookie-sign-in-url"
          className="block text-sm font-medium"
        >
          Connect a site
        </label>
        <p className="text-xs text-cd-muted">
          Already signed in on your Mac? Open the site in this browser profile
          to use that session locally. JARVIS cannot read another site’s
          cookies. For automation, open the managed browser, sign in with a
          supported passkey, OTP or account, then choose Save session in Live
          Dock.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            id="cookie-sign-in-url"
            type="text"
            inputMode="url"
            placeholder="Site or sign-in URL"
            value={signInUrl}
            onChange={(event) => setSignInUrl(event.target.value)}
            className="min-w-48 flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-sm"
          />
          <Button
            type="submit"
            disabled={cookieActionBusy || !signInUrl.trim()}
          >
            Open managed browser
          </Button>
          {siteHref && (
            <a
              href={siteHref}
              target="_blank"
              rel="noopener noreferrer"
              className="self-center text-sm underline"
            >
              Open {new URL(siteHref).hostname} on this device
            </a>
          )}
          <a
            href="/api/auth/google/connect-workspace?next=/settings"
            className="self-center text-sm underline"
          >
            Connect Google with this browser
          </a>
          <Button
            type="button"
            variant="outline"
            disabled={cookieActionBusy}
            onClick={() =>
              void openCookieSignIn("https://www.naukri.com/nlogin/login")
            }
          >
            Sign in to Naukri
          </Button>
        </div>
      </form>
      <div className="mt-4 divide-y divide-cd-line rounded-xl border border-cd-line">
        {!vaultEntries.length && (
          <p className="p-5 text-sm text-cd-muted">
            No saved sessions. Open a managed browser, sign in, then choose Save
            session.
          </p>
        )}
        {vaultEntries.map((v) => (
          <div
            key={v.id}
            className="flex flex-wrap items-center justify-between gap-3 p-4"
          >
            <div>
              <div className="font-medium">{v.site}</div>
              <p className="text-xs text-cd-muted">
                {v.revokedAt
                  ? "Disconnected"
                  : !now
                    ? "Checking expiry…"
                    : usable(v)
                      ? "Session saved until " +
                        new Date(v.expiresAt).toLocaleString()
                      : "Sign in again"}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cookieActionBusy}
                onClick={() => void openCookieSignIn(v.site)}
              >
                {now && usable(v) ? "Open site" : "Reconnect"}
              </Button>
              {!v.revokedAt && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleRevokeVault(v.id)}
                >
                  Disconnect
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
