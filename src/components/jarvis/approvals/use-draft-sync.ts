"use client";

import { newEditId, reverseDraftPatch } from "@/lib/draft-patch";
import {
  publishProposalDraft,
  subscribeProposalDraft,
} from "@/lib/proposal-draft-bus";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface FieldDef {
  label?: string;
  type?: string;
  choices?: string[];
  required?: boolean;
  clearable?: boolean;
  advanced?: boolean;
}

export interface ProposalDetail {
  id: string;
  revision: number;
  payloadHash: string;
  status: string;
  canApprove: boolean;
  kind?: string;
  entity?: string;
  operation?: string;
  after?: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  fieldDefs?: Record<string, FieldDef>;
  fieldOrigins?: Record<string, string>;
  errors?: Array<{ field: string; message: string }>;
  summary?: string;
  impact?: Record<string, unknown>;
  history?: Array<{ after?: Record<string, unknown> }>;
  executionReceipt?: {
    status?: string;
    result?: { id?: string; ok?: boolean };
  } | null;
  destinationRoute?: string;
  effects?: string[];
  expiresAt?: string;
}

type Phase = "loading" | "clean" | "dirty" | "saving" | "conflict" | "offline";

export function useDraftSync(proposalId: string) {
  const [detail, setDetail] = useState<ProposalDetail | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [statusLine, setStatusLine] = useState("Loading draft");
  const [phase, setPhase] = useState<Phase>("loading");
  const [enabled, setEnabled] = useState(true);
  const [online, setOnline] = useState(true);
  const [conflict, setConflict] = useState<{
    yourEdit: Record<string, unknown>;
    currentDraft: Record<string, unknown>;
  } | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const pending = useRef<Record<string, unknown>>({});
  const pendingClear = useRef<string[]>([]);
  const timer = useRef<number | null>(null);
  const inflight = useRef(false);
  const queuedAfterFlight = useRef(false);
  const flushRef = useRef<() => Promise<ProposalDetail | null>>(
    async () => null,
  );
  const lastEdit = useRef<{
    id: string;
    set: Record<string, unknown>;
    clear: string[];
  } | null>(null);
  const editSeq = useRef(0);
  const [sourceId] = useState(() => newEditId());
  const detailRef = useRef<ProposalDetail | null>(null);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  const hasLocalEdits = pendingCount > 0;

  const syncPendingCount = () => {
    setPendingCount(
      Object.keys(pending.current).length + pendingClear.current.length,
    );
  };

  const load = useCallback(async () => {
    const settingsRes = await fetch("/api/settings");
    if (settingsRes.ok) {
      const settings = (await settingsRes.json()) as {
        editableApprovalsEnabled?: boolean;
      };
      if (settings.editableApprovalsEnabled === false) {
        setEnabled(false);
        return;
      }
    }
    const res = await fetch(
      `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
    );
    if (!res.ok) {
      setStatusLine("Unable to refresh");
      return;
    }
    const next = (await res.json()) as ProposalDetail;
    setDetail(next);
    setDraft({ ...(next.after || {}) });
    pending.current = {};
    pendingClear.current = [];
    setPendingCount(0);
    setConflict(null);
    setPhase("clean");
    setStatusLine(next.status === "pending" ? "Ready for review" : next.status);
  }, [proposalId]);

  useEffect(() => {
    const timerId = window.setTimeout(() => {
      void load();
    }, 0);
    const reconcileRemote = async () => {
      const res = await fetch(
        `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
      );
      if (!res.ok) {
        setStatusLine("Unable to refresh");
        return;
      }
      const next = (await res.json()) as ProposalDetail;
      const hasLocal =
        Object.keys(pending.current).length > 0 ||
        pendingClear.current.length > 0;
      if (hasLocal) {
        setDetail(next);
        setConflict({
          yourEdit: {
            set: { ...pending.current },
            clear: [...pendingClear.current],
          },
          currentDraft: next.after || {},
        });
        setPhase("conflict");
        setStatusLine("Review changes · local edits kept");
        return;
      }
      setDetail(next);
      setDraft({ ...(next.after || {}) });
      setConflict(null);
      setPhase("clean");
      setStatusLine(
        next.status === "pending" ? "Ready for review" : next.status,
      );
    };
    const onOnline = () => {
      setOnline(true);
      void reconcileRemote();
    };
    const onOffline = () => setOnline(false);
    const onAccountSwitch = () => {
      pending.current = {};
      pendingClear.current = [];
      setPendingCount(0);
      setDraft({});
      setDetail(null);
      setConflict(null);
      setPhase("loading");
      setStatusLine("Account changed");
      void load();
    };
    const onLeave = (event: BeforeUnloadEvent) => {
      if (
        Object.keys(pending.current).length > 0 ||
        pendingClear.current.length > 0
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void reconcileRemote();
    };
    const stopDraftBus = subscribeProposalDraft((broadcast) => {
      if (
        broadcast.proposalId !== proposalId ||
        broadcast.sourceId === sourceId
      )
        return;
      const hasLocal =
        Object.keys(pending.current).length > 0 ||
        pendingClear.current.length > 0;
      if (hasLocal) {
        setConflict({
          yourEdit: {
            set: { ...pending.current },
            clear: [...pendingClear.current],
          },
          currentDraft: broadcast.after,
        });
        setPhase("conflict");
        setStatusLine("Review changes · local edits kept");
        return;
      }
      if (!broadcast.dirty) {
        void reconcileRemote();
        return;
      }
      setDraft({ ...broadcast.after });
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              revision: broadcast.revision || prev.revision,
              after: { ...broadcast.after },
            }
          : prev,
      );
      setConflict(null);
      setPhase("dirty");
      setStatusLine("Unsaved edits");
    });
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("beforeunload", onLeave);
    window.addEventListener("jarvis:account-switch", onAccountSwitch);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timerId);
      stopDraftBus();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("beforeunload", onLeave);
      window.removeEventListener("jarvis:account-switch", onAccountSwitch);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, proposalId, sourceId]);

  const flush = async (): Promise<ProposalDetail | null> => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (inflight.current) {
      queuedAfterFlight.current = true;
      return detailRef.current;
    }
    const current = detailRef.current;
    if (!current) return null;
    if (
      Object.keys(pending.current).length === 0 &&
      pendingClear.current.length === 0
    ) {
      return current;
    }
    const set = { ...pending.current };
    const clear = [...pendingClear.current];
    const editId =
      lastEdit.current &&
      JSON.stringify(lastEdit.current.set) === JSON.stringify(set) &&
      JSON.stringify(lastEdit.current.clear) === JSON.stringify(clear)
        ? lastEdit.current.id
        : newEditId();
    lastEdit.current = { id: editId, set, clear };
    inflight.current = true;
    setPhase("saving");
    setStatusLine("Saving");
    try {
      const res = await fetch(
        `/api/jarvis/proposals/${encodeURIComponent(proposalId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseRevision: current.revision,
            editId,
            set,
            clear,
          }),
        },
      );
      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as {
          detail?: {
            yourEdit?: Record<string, unknown>;
            currentDraft?: Record<string, unknown>;
          };
        };
        setConflict({
          yourEdit: body.detail?.yourEdit || { set, clear },
          currentDraft: body.detail?.currentDraft || current.after || {},
        });
        setPhase("conflict");
        setStatusLine("Conflict · review both edits");
        return null;
      }
      if (!res.ok) {
        setPhase("dirty");
        setStatusLine("Could not save this edit");
        return null;
      }
      pending.current = {};
      pendingClear.current = [];
      setPendingCount(0);
      lastEdit.current = null;
      const next = (await res.json()) as ProposalDetail;
      const typedDuringSave = { ...pending.current };
      setDetail(next);
      setDraft({ ...(next.after || {}), ...typedDuringSave });
      setPhase(
        Object.keys(typedDuringSave).length > 0 || pendingClear.current.length
          ? "dirty"
          : "clean",
      );
      setStatusLine("Saved");
      publishProposalDraft({
        proposalId,
        sourceId,
        revision: next.revision,
        after: { ...(next.after || {}), ...typedDuringSave },
        dirty:
          Object.keys(typedDuringSave).length > 0 ||
          pendingClear.current.length > 0,
      });
      return next;
    } catch {
      setOnline(false);
      setPhase("offline");
      setStatusLine("Offline · edits kept in this session");
      return null;
    } finally {
      inflight.current = false;
      if (queuedAfterFlight.current) {
        queuedAfterFlight.current = false;
        void flush();
      }
    }
  };

  const scheduleFlush = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void flush();
    }, 400);
  };

  const publishLocalDraft = (
    after: Record<string, unknown>,
    dirty: boolean,
  ) => {
    publishProposalDraft({
      proposalId,
      sourceId,
      revision: detailRef.current?.revision ?? 0,
      after,
      dirty,
    });
  };

  const queueEdit = (key: string, value: unknown) => {
    editSeq.current += 1;
    setDraft((prev) => ({ ...prev, [key]: value }));
    pending.current = { ...pending.current, [key]: value };
    pendingClear.current = pendingClear.current.filter((item) => item !== key);
    publishLocalDraft(
      { ...(detailRef.current?.after || {}), ...pending.current, [key]: value },
      true,
    );
    syncPendingCount();
    setPhase("dirty");
    scheduleFlush();
  };

  const queueClear = (key: string) => {
    editSeq.current += 1;
    setDraft((prev) => ({ ...prev, [key]: null }));
    pendingClear.current = Array.from(new Set([...pendingClear.current, key]));
    const nextPending = { ...pending.current };
    delete nextPending[key];
    pending.current = nextPending;
    publishLocalDraft(
      {
        ...(detailRef.current?.after || {}),
        ...nextPending,
        [key]: null,
      },
      true,
    );
    syncPendingCount();
    setPhase("dirty");
    scheduleFlush();
  };

  const undo = async () => {
    const previous = detail?.history?.[detail.history.length - 1]?.after;
    if (!previous || !detail) return;
    editSeq.current += 1;
    const reverse = reverseDraftPatch(draft, previous);
    pending.current = { ...reverse.set };
    pendingClear.current = reverse.clear;
    syncPendingCount();
    setDraft({ ...previous });
    setPhase("dirty");
    await flush();
  };

  const getStamp = useCallback(
    () => ({
      id: proposalId,
      revision: detailRef.current?.revision ?? 0,
      editSeq: editSeq.current,
      dirty:
        Object.keys(pending.current).length > 0 ||
        pendingClear.current.length > 0 ||
        inflight.current,
    }),
    [proposalId],
  );

  useEffect(() => {
    flushRef.current = flush;
  });

  useEffect(() => {
    return () => {
      if (
        Object.keys(pending.current).length > 0 ||
        pendingClear.current.length > 0
      ) {
        void flushRef.current();
      }
    };
  }, [proposalId]);

  const snapshot = useMemo(
    () => ({
      phase,
      online,
      canApprove: Boolean(detail?.canApprove),
      renderedRevision: detail?.revision ?? 0,
      ack: {
        revision: detail?.revision ?? 0,
        payloadHash: detail?.payloadHash ?? "",
      },
      hasLocalEdits:
        pendingCount > 0 || phase === "dirty" || phase === "saving",
    }),
    [detail, online, pendingCount, phase],
  );

  return {
    detail,
    draft,
    statusLine,
    phase,
    enabled,
    online,
    conflict,
    hasLocalEdits,
    snapshot,
    editSeq,
    getStamp,
    load,
    flush,
    queueEdit,
    queueClear,
    undo,
    setStatusLine,
  };
}
