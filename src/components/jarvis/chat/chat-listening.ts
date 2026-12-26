export interface ListeningPendingQuestionDto {
  id: string;
  text: string;
  createdAt: string;
}

export interface ListeningStateDto {
  active: boolean;
  pendingCount: number;
  pendingQuestions: ListeningPendingQuestionDto[];
  constraints: string[];
}

export function normalizeListeningState(
  raw: unknown,
): ListeningStateDto | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  if (candidate.active !== true) return null;
  const rawQuestions = Array.isArray(candidate.pendingQuestions)
    ? candidate.pendingQuestions
    : [];
  const pendingQuestions: ListeningPendingQuestionDto[] = [];
  for (const item of rawQuestions) {
    if (!item || typeof item !== "object") continue;
    const q = item as Record<string, unknown>;
    const text = typeof q.text === "string" ? q.text.trim() : "";
    if (!text) continue;
    pendingQuestions.push({
      id:
        typeof q.id === "string" && q.id.trim()
          ? q.id
          : `q-${pendingQuestions.length + 1}`,
      text,
      createdAt: typeof q.createdAt === "string" ? q.createdAt : "",
    });
  }
  const constraints = Array.isArray(candidate.constraints)
    ? candidate.constraints.filter(
        (c): c is string => typeof c === "string" && c.trim().length > 0,
      )
    : [];
  const pendingCount =
    typeof candidate.pendingCount === "number" &&
    Number.isFinite(candidate.pendingCount) &&
    candidate.pendingCount >= 0
      ? Math.max(Math.floor(candidate.pendingCount), pendingQuestions.length)
      : pendingQuestions.length;
  return {
    active: true,
    pendingCount,
    pendingQuestions,
    constraints,
  };
}

export function hasListeningField(
  obj: unknown,
): obj is { listeningState?: unknown } {
  return Boolean(obj && typeof obj === "object" && "listeningState" in obj);
}
