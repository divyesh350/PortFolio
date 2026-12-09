/**
 * @file use-approval-sync.ts
 * @description Shared singleton SSE hook (`useApprovalSync`) subscribing to
 *              `/api/jarvis/approvals/stream` (one connection per browser tab)
 *              plus local `jarvis:approval-decided` CustomEvent fallback so
 *              Web Chat, Live Voice, Browser Dock, Notification Center, and Telegram
 *              stay synchronized in real time.
 *
 * @author Divyesh
 * @created 2026-12-09
 */

"use client";

import { useEffect, useRef } from "react";
import type { MutatedDomain } from "@/server/jarvis/proposal-repository";

export interface ApprovalDecidedEvent {
  type: "approval_decided";
  proposalId: string;
  status: "approved" | "rejected" | string;
  decision: "approve" | "reject" | "modify" | string;
  kind?: string;
  summary?: string;
  resolvedAt?: string | null;
  channel?: string;
  mutatedDomains?: MutatedDomain[] | string[];
}

type Listener = (event: ApprovalDecidedEvent) => void;

const LOCAL_EVENT_NAME = "jarvis:approval-decided";

const listeners = new Set<Listener>();
let activeAbort: AbortController | null = null;
let reconnectTimer: number | null = null;
let windowListenerAttached = false;

function dispatchToListeners(evt: ApprovalDecidedEvent) {
  for (const fn of listeners) {
    try {
      fn(evt);
    } catch {
      // Ignore individual subscriber errors
    }
  }
}

function handleWindowEvent(e: Event) {
  const custom = e as CustomEvent<ApprovalDecidedEvent>;
  if (custom.detail && custom.detail.proposalId) {
    dispatchToListeners(custom.detail);
  }
}

function stopStreamIfUnused() {
  if (listeners.size > 0) return;
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
  if (reconnectTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (windowListenerAttached && typeof window !== "undefined") {
    window.removeEventListener(LOCAL_EVENT_NAME, handleWindowEvent);
    windowListenerAttached = false;
  }
}

function ensureSharedStream() {
  if (typeof window === "undefined" || listeners.size === 0) return;
  if (!windowListenerAttached) {
    window.addEventListener(LOCAL_EVENT_NAME, handleWindowEvent);
    windowListenerAttached = true;
  }
  if (activeAbort) return;

  const controller = new AbortController();
  activeAbort = controller;

  void (async () => {
    try {
      const res = await fetch("/api/jarvis/approvals/stream", {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error("Approval stream unavailable");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!controller.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let splitIdx = buffer.indexOf("\n\n");
        while (splitIdx !== -1) {
          const block = buffer.slice(0, splitIdx).trim();
          buffer = buffer.slice(splitIdx + 2);
          if (block) {
            let eventType = "message";
            const dataLines: string[] = [];
            for (const line of block.split("\n")) {
              if (line.startsWith(":")) continue;
              if (line.startsWith("event:")) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (eventType === "approval_decided" && dataLines.length > 0) {
              try {
                const parsed = JSON.parse(
                  dataLines.join("\n"),
                ) as ApprovalDecidedEvent;
                if (parsed?.proposalId) {
                  dispatchToListeners(parsed);
                }
              } catch {
                // Ignore malformed SSE event
              }
            }
          }
          splitIdx = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Ignore abort / transient stream disconnects
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
      }
      if (!controller.signal.aborted && listeners.size > 0) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          ensureSharedStream();
        }, 4000);
      }
    }
  })();
}

/** Broadcast an approval decision locally so sibling mounted surfaces update immediately. */
export function broadcastLocalApprovalDecision(
  event: ApprovalDecidedEvent,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(LOCAL_EVENT_NAME, { detail: event }));
}

/**
 * Subscribe to cross-surface `approval_decided` events over a single shared SSE stream.
 */
export function useApprovalSync(onDecided: Listener): void {
  const cbRef = useRef<Listener>(onDecided);
  useEffect(() => {
    cbRef.current = onDecided;
  }, [onDecided]);

  useEffect(() => {
    const wrapped: Listener = (evt) => cbRef.current(evt);
    listeners.add(wrapped);
    ensureSharedStream();
    return () => {
      listeners.delete(wrapped);
      stopStreamIfUnused();
    };
  }, []);
}
