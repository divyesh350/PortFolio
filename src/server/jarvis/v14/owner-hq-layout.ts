export const OWNER_HQ_WIDGET_IDS = [
  "micro_apps",
  "tenant_funnel",
  "command_orb",
  "browser_fleet",
  "platform_pulse",
  "owner_skills_deck",
  "routines_board",
] as const;

export const DEFAULT_OWNER_HQ_LAYOUT = {
  lg: [
    { i: "micro_apps", x: 0, y: 0, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "tenant_funnel", x: 0, y: 4, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "command_orb", x: 3, y: 0, w: 6, h: 6, static: true },
    { i: "browser_fleet", x: 9, y: 0, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "platform_pulse", x: 9, y: 4, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "owner_skills_deck", x: 0, y: 6, w: 6, h: 5, minW: 4, minH: 3 },
    { i: "routines_board", x: 6, y: 6, w: 6, h: 5, minW: 4, minH: 3 },
  ],
  md: [],
  sm: OWNER_HQ_WIDGET_IDS.map((id, index) => ({
    i: id,
    x: 0,
    y: index,
    w: 12,
    h: 4,
  })),
  enabledWidgets: [...OWNER_HQ_WIDGET_IDS],
};
