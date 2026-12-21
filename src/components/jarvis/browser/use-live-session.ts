import { createFrameStore } from "./frame-store";
import { useEffect, useRef, useState } from "react";
import {
  ACTIVE_SESSION_STATUSES,
  Session,
  TERMINAL_SESSION_STATUSES,
} from "./browser-model";

import type { useBrowserState } from "./use-browser-state";
export function useLiveSession({
  activeSessionId,
  videoSession,
}: Pick<
  ReturnType<typeof useBrowserState>,
  "activeSessionId" | "videoSession"
>) {
  const [frameStore] = useState(createFrameStore);
  const setLiveFrameB64 = frameStore.getState().setImage;
  const [review, setReview] = useState<{
    sessionId: string;
    id?: string;
    stage: string;
    site: string;
    answers: Record<string, string>;
    missing: string[];
  } | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [resolved, setResolved] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<string>("idle");

  const livePageSessionId =
    liveStatus !== "queued" && ACTIVE_SESSION_STATUSES.has(liveStatus)
      ? activeSessionId
      : null;
  const [liveSteps, setLiveSteps] = useState<
    Array<{ ts: string; message: string }>
  >([]);

  const imgRef = useRef<HTMLImageElement | null>(null);

  // Subscribe to SSE screencast frames + resilient frame polling fallback for activeSessionId
  useEffect(() => {
    setLiveFrameB64(null);
    if (!activeSessionId) return;
    const controller = new AbortController();
    let pending = false;
    let cancelled = false;
    let pollTimer: number | null = null;
    const videoActive = videoSession === activeSessionId;
    let es: EventSource | null = null;
    const stopStreaming = () => {
      controller.abort();
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (es !== null) {
        es.close();
        es = null;
      }
    };

    const fetchLatestFrame = async () => {
      if (pending || cancelled || document.hidden) return;
      pending = true;
      try {
        const res = await fetch(
          `/api/browser/sessions/${activeSessionId}/frame${videoActive ? "?metadata=1" : ""}`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          imageBase64?: string | null;
          stage?: string;
          targetUrl?: string;
          submitProposalId?: string;
          applicationReview?: {
            answers?: Record<string, string>;
            unknownQuestions?: string[];
          };
          status?: string;
          stepLogJson?: { steps?: Array<{ ts: string; message: string }> };
        };
        if (cancelled) return;
        setReview(
          data.applicationReview
            ? {
                sessionId: activeSessionId,
                id:
                  data.status === "review" ? data.submitProposalId : undefined,
                stage: data.stage ?? "",
                site: data.targetUrl ?? "",
                answers: data.applicationReview.answers ?? {},
                missing: data.applicationReview.unknownQuestions ?? [],
              }
            : null,
        );
        if (data.imageBase64) setLiveFrameB64(data.imageBase64);
        if (data.status) {
          setLiveStatus(data.status);
          if (TERMINAL_SESSION_STATUSES.has(data.status)) {
            stopStreaming();
          }
        }
        if (data.stepLogJson?.steps) setLiveSteps(data.stepLogJson.steps);
      } catch {
        // Retry transient errors on the next tick.
      } finally {
        pending = false;
      }
    };

    void fetchLatestFrame();
    pollTimer = window.setInterval(() => {
      void fetchLatestFrame();
    }, 2000);

    if (videoActive)
      return () => {
        cancelled = true;
        stopStreaming();
      };
    es = new EventSource(`/api/browser/sessions/${activeSessionId}/stream`);
    es.addEventListener("snapshot", (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          session?: Session;
          imageBase64?: string | null;
        };
        if (data.imageBase64) setLiveFrameB64(data.imageBase64);
        if (data.session) {
          setLiveStatus(data.session.status);
          setLiveSteps(data.session.stepLogJson?.steps ?? []);
          if (TERMINAL_SESSION_STATUSES.has(data.session.status)) {
            stopStreaming();
          }
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener("frame", (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          type?: string;
          imageBase64?: string;
          status?: string;
          stepLogJson?: { steps?: Array<{ ts: string; message: string }> };
        };
        if (data.imageBase64) setLiveFrameB64(data.imageBase64);
        if (data.status) {
          setLiveStatus(data.status);
          if (TERMINAL_SESSION_STATUSES.has(data.status)) {
            stopStreaming();
          }
        }
        if (data.stepLogJson?.steps) setLiveSteps(data.stepLogJson.steps);
      } catch {
        // ignore
      }
    });
    return () => {
      cancelled = true;
      stopStreaming();
    };
  }, [activeSessionId, videoSession, setLiveFrameB64]);
  return {
    setLiveStatus,
    setLiveFrameB64,
    setLiveSteps,
    review,
    deciding,
    setDeciding,
    setResolved,
    imgRef,
    liveStatus,
    livePageSessionId,
    resolved,
    frameStore,
    liveSteps,
  };
}
