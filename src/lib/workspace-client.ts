export async function workspace<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/jarvis/" + path, {
    cache: "no-store",
    signal,
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.ok === false || data.success === false)
    throw Error(
      typeof data?.detail === "string"
        ? data.detail
        : data?.execution?.error ||
            data?.error ||
            "Could not verify this request. Refresh before retrying.",
    );
  return data;
}
