export const COMMAND_CENTER_WIDGET_IDS = [
  "micro_apps",
  "calendar_clocks",
  "command_orb",
  "inbox_triage",
  "today_pulse",
  "skills_deck",
  "routines_board",
] as const;

export type CommandCenterWidgetId = (typeof COMMAND_CENTER_WIDGET_IDS)[number];

export const DEFAULT_COMMAND_CENTER_LAYOUT = {
  lg: [
    { i: "micro_apps", x: 0, y: 0, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "calendar_clocks", x: 0, y: 4, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "command_orb", x: 3, y: 0, w: 6, h: 6, static: true },
    { i: "inbox_triage", x: 9, y: 0, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "today_pulse", x: 9, y: 4, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "skills_deck", x: 0, y: 6, w: 6, h: 5, minW: 4, minH: 3 },
    { i: "routines_board", x: 6, y: 6, w: 6, h: 5, minW: 4, minH: 3 },
  ],
  md: [
    { i: "micro_apps", x: 0, y: 0, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "calendar_clocks", x: 0, y: 4, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "command_orb", x: 3, y: 0, w: 6, h: 6, static: true },
    { i: "inbox_triage", x: 9, y: 0, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "today_pulse", x: 9, y: 4, w: 3, h: 4, minW: 2, minH: 2 },
    { i: "skills_deck", x: 0, y: 6, w: 6, h: 5, minW: 4, minH: 3 },
    { i: "routines_board", x: 6, y: 6, w: 6, h: 5, minW: 4, minH: 3 },
  ],
  sm: COMMAND_CENTER_WIDGET_IDS.map((id, index) => ({
    i: id,
    x: 0,
    y: index,
    w: 12,
    h: 4,
  })),
  enabledWidgets: [...COMMAND_CENTER_WIDGET_IDS],
};
