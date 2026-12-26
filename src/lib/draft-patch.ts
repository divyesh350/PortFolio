export function reverseDraftPatch(
  current: Record<string, unknown>,
  previous: Record<string, unknown>,
): { set: Record<string, unknown>; clear: string[] } {
  const set: Record<string, unknown> = {};
  const clear: string[] = [];
  const keys = new Set([...Object.keys(current), ...Object.keys(previous)]);
  for (const key of [...keys].sort()) {
    const inPrevious = Object.prototype.hasOwnProperty.call(previous, key);
    const inCurrent = Object.prototype.hasOwnProperty.call(current, key);
    const previousValue = inPrevious ? previous[key] : undefined;
    const currentValue = inCurrent ? current[key] : undefined;
    if (!inPrevious) {
      if (inCurrent) clear.push(key);
      continue;
    }
    if (previousValue === null) {
      if (inCurrent && currentValue !== null) clear.push(key);
      continue;
    }
    if (!inCurrent || currentValue !== previousValue) {
      set[key] = previousValue;
    }
  }
  return { set, clear };
}

export function newEditId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `edit-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
