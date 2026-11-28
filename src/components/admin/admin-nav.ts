/**
 * @file admin-nav.ts
 * @description Navigation structure and active-link resolution for the Admin Command Deck.
 *              Organizes the fixed admin rail into SITE, LIFE OS, and JARVIS groups
 *              and highlights only the single longest matching href.
 *
 * @responsibilities
 * - Define SITE, LIFE OS, and JARVIS admin navigation groups.
 * - Resolve the single longest matching href for a given pathname (/admin is exact).
 *
 * @dependencies
 * - None
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 * - tests/jarvis-operator.test.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

export interface AdminNavLink {
  href: string;
  label: string;
}

export interface AdminNavGroup {
  group: string;
  tagline: string;
  links: readonly AdminNavLink[];
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroup[] = [
  {
    group: "SITE",
    tagline: "one instrument, then the work",
    links: [
      { href: "/admin", label: "Overview" },
      { href: "/admin/projects", label: "Projects" },
      { href: "/admin/experience", label: "Experience" },
      { href: "/admin/skills", label: "Skills" },
      { href: "/admin/resume", label: "Resume" },
    ],
  },
  {
    group: "LIFE OS",
    tagline: "second brain & execution",
    links: [
      { href: "/admin/goals", label: "Goals" },
      { href: "/admin/workspace", label: "Workspace" },
      { href: "/admin/habits", label: "Habits" },
      { href: "/admin/finance", label: "Finance" },
      { href: "/admin/career", label: "Career" },
    ],
  },
  {
    group: "JARVIS",
    tagline: "autonomous operations",
    links: [
      { href: "/admin/jarvis", label: "Center" },
      { href: "/admin/brain", label: "Brain" },
      { href: "/admin/schedules", label: "Schedules" },
      { href: "/admin/settings", label: "Keys" },
      { href: "/admin/preferences", label: "Settings" },
    ],
  },
] as const;

/**
 * Returns the single longest matching nav href for the current pathname.
 * `/admin` matches only `/admin` exactly; nested routes match their longest ancestor/exact href.
 */
export function resolveActiveAdminNavHref(
  pathname: string | null | undefined,
  groups: readonly AdminNavGroup[] = ADMIN_NAV_GROUPS,
): string | null {
  if (!pathname) return null;
  const normalized =
    pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  let bestHref: string | null = null;
  for (const grp of groups) {
    for (const link of grp.links) {
      const isMatch =
        link.href === "/admin"
          ? normalized === "/admin"
          : normalized === link.href || normalized.startsWith(link.href + "/");
      if (isMatch && (!bestHref || link.href.length > bestHref.length)) {
        bestHref = link.href;
      }
    }
  }

  return bestHref;
}
