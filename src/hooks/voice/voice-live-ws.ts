export function liveVoiceWsUrl(protocol: string, host: string): string {
  const proto = protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${host}/api/voice/realtime/ws`;
}

export function openLiveVoiceSocket(
  wsUrl: string,
  timeoutMs = 2500,
): Promise<WebSocket | null> {
  if (typeof WebSocket === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const ws = new WebSocket(wsUrl);
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve(null);
    }, timeoutMs);
    ws.onopen = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ws);
    };
    ws.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(null);
    };
  });
}
