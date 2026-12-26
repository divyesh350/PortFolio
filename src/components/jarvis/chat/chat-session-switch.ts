export function abortInFlightHistory(
  controller: AbortController | null,
): AbortController {
  controller?.abort();
  return new AbortController();
}

export function shouldApplyHistoryResponse(
  request: AbortController,
  active: AbortController | null,
): boolean {
  return !request.signal.aborted && active === request;
}

export function restoreSessionAfterHardRefresh<T extends { id: string }>(
  sessions: T[],
  storedId: string | null,
): T | null {
  if (storedId) {
    const match = sessions.find((session) => session.id === storedId);
    if (match) return match;
  }
  return sessions[0] ?? null;
}

export function nextSessionAfterDelete<T extends { id: string }>(
  sessions: T[],
  deletedId: string,
  activeId: string | null,
): { remaining: T[]; nextActive: T | null; switched: boolean } {
  const remaining = sessions.filter((session) => session.id !== deletedId);
  if (activeId !== deletedId) {
    return {
      remaining,
      nextActive: remaining.find((session) => session.id === activeId) ?? null,
      switched: false,
    };
  }
  return {
    remaining,
    nextActive: remaining[0] ?? null,
    switched: true,
  };
}

export function sessionSwitchClearsLocalState(): {
  messages: [];
  failedDraftsCleared: true;
  draftTurnId: null;
} {
  return {
    messages: [],
    failedDraftsCleared: true,
    draftTurnId: null,
  };
}
