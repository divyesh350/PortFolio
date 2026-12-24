import type { JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";

export async function readRecords<T>(
  path: string,
  signal: AbortSignal,
): Promise<T[]> {
  const read = async (resource: string) => {
    const response = await fetch("/api/life-os/" + resource, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw Error("Unable to load " + resource);
    return response.json() as Promise<unknown>;
  };
  if (path === "goals") {
    try {
      const tree = (await read("goals/tree")) as { flatGoals?: T[] };
      if (Array.isArray(tree.flatGoals)) return tree.flatGoals;
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  const rows = await read(path);
  if (!Array.isArray(rows)) throw Error("Expected a list for " + path);
  return rows;
}

export async function writeRecord(
  notify: (notice: JarvisBannerNotice) => void,
  url: string,
  init: RequestInit,
) {
  try {
    const response = await fetch(url, init);
    if (response.ok) return response;
    const detail = (await response.json().catch(() => null))?.detail;
    notify({
      tone: "bad",
      text:
        typeof detail === "string"
          ? detail
          : url === "/api/life-os/tasks"
            ? "Could not confirm task creation. Refresh the list before retrying."
            : "Could not save changes. Check your connection and try again.",
    });
    return { ok: false };
  } catch {
    // A network error must not clear the form or report success.
  }
  notify({
    tone: "bad",
    text: "Could not save changes. Check your connection and try again.",
  });
  return { ok: false };
}
