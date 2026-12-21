/**
 * @file ist-format.ts
 * @description Deterministic Asia/Kolkata (UTC+05:30) date/time and Indian number
 *              formatting utilities that produce identical strings on server-side rendering (UTC)
 *              and client browsers across any timezone or ICU locale.
 *
 * @responsibilities
 * - Format timestamps deterministically in IST without `toLocaleTimeString()` / `toLocaleDateString()` drift.
 * - Format Indian-grouped integers consistently across server and client hydration.
 * - Render proposal expiry hints deterministically during SSR and enrich post-mount.
 *
 * @dependencies
 * - None (pure TypeScript utilities)
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 * - src/components/admin/jarvis/live-call-drawer.tsx
 * - src/components/admin/jarvis/task-card.tsx
 * - src/components/admin/jarvis/money-os-dashboard.tsx
 * - src/components/admin/jarvis/career-pipeline-panel.tsx
 * - src/components/admin/notifications/notification-center.tsx
 * - src/components/admin/brain/test-chat.tsx
 * - src/components/admin/brain/persona-manager.tsx
 * - src/components/admin/brain/memory-inspector.tsx
 * - src/components/admin/settings/settings-dashboard.tsx
 * - src/components/admin/settings/preferences-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-26
 */

const IST_OFFSET_MS = 330 * 60 * 1000;
const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function toIstShiftedDate(
  value: Date | string | null | undefined,
): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms)) return null;
  return new Date(ms + IST_OFFSET_MS);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatShiftedTime12h(shifted: Date): string {
  const hours24 = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const period = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  return `${pad2(hours12)}:${pad2(minutes)} ${period}`;
}

/**
 * Formats an instant as deterministic 12-hour IST clock time (e.g. `09:35 PM`).
 */
export function formatIstTime(value: Date | string | null | undefined): string {
  const shifted = toIstShiftedDate(value);
  if (!shifted) return "";
  return formatShiftedTime12h(shifted);
}

/**
 * Formats an instant as deterministic IST date (`26 Nov 2026`), or null if invalid/empty.
 */
export function formatIstDate(
  value: Date | string | null | undefined,
): string | null {
  const shifted = toIstShiftedDate(value);
  if (!shifted) return null;
  const day = shifted.getUTCDate();
  const month = SHORT_MONTHS[shifted.getUTCMonth()] ?? "Jan";
  const year = shifted.getUTCFullYear();
  return `${day} ${month} ${year}`;
}

/**
 * Formats an instant as deterministic IST date & time (`26 Nov 2026, 09:35 PM IST`).
 */
export function formatIstDateTime(
  value: Date | string | null | undefined,
): string | null {
  const shifted = toIstShiftedDate(value);
  if (!shifted) return null;
  const day = shifted.getUTCDate();
  const month = SHORT_MONTHS[shifted.getUTCMonth()] ?? "Jan";
  const year = shifted.getUTCFullYear();
  return `${day} ${month} ${year}, ${formatShiftedTime12h(shifted)} IST`;
}

/**
 * Formats an instant as compact IST date & time without year (`26 Nov, 09:35 PM IST`).
 */
export function formatIstDateTimeShort(
  value: Date | string | null | undefined,
): string {
  const shifted = toIstShiftedDate(value);
  if (!shifted) return "";
  const day = shifted.getUTCDate();
  const month = SHORT_MONTHS[shifted.getUTCMonth()] ?? "Jan";
  return `${day} ${month}, ${formatShiftedTime12h(shifted)} IST`;
}

/**
 * Formats proposal expiry deterministically during SSR (`nowMs === null`) and with live
 * remaining hours once mounted on the client (`nowMs` from `useEffect`).
 */
export function formatProposalExpiryHint(
  expiresAt: Date | string,
  nowMs: number | null,
): string {
  if (nowMs === null) {
    const time = formatIstTime(expiresAt);
    return time ? `Until ${time} IST` : "24h window";
  }
  const expiresMs = new Date(expiresAt).getTime();
  if (Number.isNaN(expiresMs)) return "24h window";
  const msLeft = expiresMs - nowMs;
  if (msLeft <= 0) return "Expiring";
  const hours = Math.ceil(msLeft / (60 * 60 * 1000));
  return hours >= 24 ? "24h window" : `${hours}h left`;
}

/**
 * Formats an integer with Indian digit grouping (`1,00,000`) identically on Node and browsers.
 */
export function formatNumberIN(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  if (digits.length <= 3) return `${sign}${digits}`;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${sign}${rest},${lastThree}`;
}
