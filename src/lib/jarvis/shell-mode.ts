/**
 * @file shell-mode.ts
 * @description Temporary runtime presentation-only shell switcher and theme
 *              preference resolver for the JARVIS Spatial migration (FE-02–FE-05).
 *              Never alters auth, API contracts, permissions, or agent runtime.
 */

export type JarvisShellMode = "spatial" | "legacy";
export type JarvisThemePref = "light" | "dark" | "system";

export const SHELL_COOKIE_NAME = "jv_shell";
export const THEME_COOKIE_NAME = "jv_theme";
export const OPAQUE_COOKIE_NAME = "jv_opaque";

export function parseShellMode(
  value: string | null | undefined,
): JarvisShellMode | null {
  if (value === "spatial" || value === "legacy") return value;
  return null;
}

export function resolveShellMode(
  queryParam: string | null | undefined,
  cookieValue: string | null | undefined,
  envDefault: string | undefined = process.env.JARVIS_DEFAULT_SHELL,
): JarvisShellMode {
  return (
    parseShellMode(queryParam) ??
    parseShellMode(cookieValue) ??
    (envDefault === "spatial" ? "spatial" : "legacy")
  );
}

export function resolveThemePref(
  cookieValue: string | null | undefined,
): JarvisThemePref {
  if (
    cookieValue === "light" ||
    cookieValue === "dark" ||
    cookieValue === "system"
  ) {
    return cookieValue;
  }
  return "system";
}

export function resolveOpaquePref(
  cookieValue: string | null | undefined,
): boolean {
  return cookieValue === "1" || cookieValue === "true";
}

/**
 * Client-side helper to persist appearance/opaque preferences without reloading.
 */
export function setCookiePreference(name: string, value: string): void {
  if (typeof document === "undefined") return;
  const maxAge = 60 * 60 * 24 * 365;
  document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`;
}

/**
 * Inline pre-paint script injected into `(jarvis)/layout.tsx` to resolve
 * `data-theme` before first paint so Light/Dark/System causes zero flicker.
 */
export function buildPrePaintThemeScript(): string {
  return `(() => {
  try {
    const root = document.getElementById("jarvis-spatial-root");
    if (!root) return;
    const pref = root.getAttribute("data-theme-pref") || "system";
    const resolved = pref === "system"
      ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : pref;
    root.setAttribute("data-theme", resolved);
  } catch {}
})();`;
}
