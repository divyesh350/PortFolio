export const LIFE_OS_TABS = [
  "tasks",
  "habits",
  "goals",
  "projects",
  "finance",
  "areas",
  "schedules",
  "reminders",
  "notifications",
] as const;

export type LifeOsTab = (typeof LIFE_OS_TABS)[number];

export function parseLifeOsSearch(search: string): {
  tab: LifeOsTab | null;
  id: string | null;
} {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  const rawTab = params.get("tab");
  const tab = LIFE_OS_TABS.includes(rawTab as LifeOsTab)
    ? (rawTab as LifeOsTab)
    : null;
  const id = params.get("id");
  return { tab, id: id && id.trim() ? id : null };
}
