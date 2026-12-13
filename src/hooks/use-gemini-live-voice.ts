"use client";

import { useCallback, useRef, useState } from "react";

export type LiveVoiceEngineMode = "classic" | "gemini_live" | "local_kokoro";

interface LiveSessionMeta {
  sessionId: string;
  tier: string;
}

export function useGeminiLiveVoice() {
  const [mode, setMode] = useState<LiveVoiceEngineMode>("classic");
  const [standby, setStandby] = useState(false);
  const [costLabel, setCostLabel] = useState("CLASSIC");
  const socketRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef<LiveSessionMeta | null>(null);

  const connect = useCallback(async () => {
    if (mode !== "gemini_live") return false;
    const res = await fetch("/api/jarvis/voice/live-token", { method: "POST" });
    if (!res.ok) return false;
    const payload = (await res.json()) as {
      token: string;
      wsEndpoint: string;
      sessionId: string;
      liveCostRatePerMin?: { tier?: string };
    };
    sessionRef.current = {
      sessionId: payload.sessionId,
      tier: payload.liveCostRatePerMin?.tier ?? "byok",
    };
    setCostLabel(
      payload.liveCostRatePerMin?.tier === "free" ? "FREE TIER" : "LIVE",
    );
    const ws = new WebSocket(
      `${payload.wsEndpoint}?token=${encodeURIComponent(payload.token)}`,
    );
    socketRef.current = ws;
    return true;
  }, [mode]);

  const disconnect = useCallback(() => {
    socketRef.current?.close();
    socketRef.current = null;
    setStandby(false);
  }, []);

  const enterStandby = useCallback(() => {
    setStandby(true);
  }, []);

  return {
    mode,
    setMode,
    standby,
    costLabel,
    connect,
    disconnect,
    enterStandby,
    sessionRef,
  };
}
