/**
 * @file admin-nav.ts
 * @description Canonical navigation tree and longest-prefix active route resolver
 *              for JARVIS Command Deck v9 (`/admin/**`).
 *
 * @responsibilities
 * - Define Command, Workspace, and System navigation groups with chord hints.
 * - Resolve exact active navigation href without leaving `/admin` highlighted on sub-routes.
 *
 * @dependencies
 * - None (pure config)
 *
 * @usedBy
 * - src/components/shell/Sidebar.tsx
 * - src/components/admin/admin-shell.tsx
 * - src/components/ui/command-palette.tsx
 * - src/components/admin/quick-capture-modal.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

export interface AdminNavLink {
  href: string;
  label: string;
  description?: string;
  shortcut?: string;
  iconName?:
    | "today"
    | "chat"
    | "goals"
    | "tasks"
    | "habits"
    | "money"
    | "career"
    | "brain"
    | "automations"
    | "resume"
    | "content"
    | "connections"
    | "preferences"
    | "usage";
}

export interface AdminNavGroup {
  label: string;
  links: readonly AdminNavLink[];
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroup[] = [
  {
    label: "Command",
    links: [
      {
        href: "/admin",
        label: "Today",
        description: "Daily brief, open tasks, habits, and goals",
        shortcut: "g t",
        iconName: "today",
      },
      {
        href: "/admin/chat",
        label: "Chat",
        description: "JARVIS assistant & Live Voice Call",
        shortcut: "g c",
        iconName: "chat",
      },
    ],
  },
  {
    label: "Workspace",
    links: [
      {
        href: "/admin/goals",
        label: "Goals",
        description: "Short, mid, and long-horizon goals",
        shortcut: "g o",
        iconName: "goals",
      },
      {
        href: "/admin/workspace",
        label: "Tasks",
        description: "Active backlog & project tasks",
        shortcut: "g k",
        iconName: "tasks",
      },
      {
        href: "/admin/habits",
        label: "Habits",
        description: "Daily check-ins and streaks",
        shortcut: "g h",
        iconName: "habits",
      },
      {
        href: "/admin/finance",
        label: "Money",
        description: "Loan payoff, expenses, and cashflow",
        shortcut: "g m",
        iconName: "money",
      },
      {
        href: "/admin/career",
        label: "Career",
        description: "Job scout pipeline & applications",
        iconName: "career",
      },
    ],
  },
  {
    label: "System",
    links: [
      {
        href: "/admin/brain",
        label: "Brain",
        description: "Knowledge vault & memory graph",
        shortcut: "g b",
        iconName: "brain",
      },
      {
        href: "/admin/schedules",
        label: "Automations",
        description: "Schedules, nudges & cron execution",
        shortcut: "g a",
        iconName: "automations",
      },
      {
        href: "/admin/resume",
        label: "Resume",
        description: "PDF versions & portfolio sync",
        iconName: "resume",
      },
      {
        href: "/admin/projects",
        label: "Content",
        description: "Projects, experience & skills CMS",
        iconName: "content",
      },
      {
        href: "/admin/usage",
        label: "Usage & Errors",
        description: "AI tokens, rotation quotas, errors & APIs",
        shortcut: "g u",
        iconName: "usage",
      },
      {
        href: "/admin/settings",
        label: "Connections",
        description: "AI keys, Google, Telegram & storage",
        shortcut: "g s",
        iconName: "connections",
      },
      {
        href: "/admin/preferences",
        label: "Preferences",
        description: "Persona, salutation & voice twins",
        shortcut: "g p",
        iconName: "preferences",
      },
    ],
  },
];

const LEGACY_COMPAT_ROUTES: readonly string[] = [
  "/admin/jarvis",
  "/admin/experience",
  "/admin/skills",
];

/**
 * Resolves the longest matching admin nav href for a pathname so nested routes
 * (e.g. `/admin/finance`) never leave `/admin` highlighted.
 */
export function resolveActiveAdminNavHref(
  pathname: string | null | undefined,
  groups: readonly AdminNavGroup[] = ADMIN_NAV_GROUPS,
): string | null {
  const clean = pathname?.trim();
  if (!clean) return null;

  const normalized =
    clean.length > 1 && clean.endsWith("/") ? clean.slice(0, -1) : clean;

  const candidates = [
    ...groups.flatMap((g) => g.links.map((l) => l.href)),
    ...LEGACY_COMPAT_ROUTES,
  ];

  let bestMatch: string | null = null;
  for (const href of candidates) {
    const matches =
      href === "/admin"
        ? normalized === "/admin"
        : normalized === href || normalized.startsWith(`${href}/`);
    if (matches && (!bestMatch || href.length > bestMatch.length)) {
      bestMatch = href;
    }
  }

  return bestMatch;
}
