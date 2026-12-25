"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Keyboard,
  Maximize,
  Minimize,
  RotateCw,
  Volume2,
  VolumeX,
  Wifi,
} from "lucide-react";

const PREFERRED_MIMES = [
  'video/mp4; codecs="avc1.42E01F, mp4a.40.2"',
  'video/mp4; codecs="avc1.42C01F, mp4a.40.2"',
];

const SPECIAL_KEYS = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Space",
]);

export type LiveBrowserInputEvent =
  | { type: "click"; x: number; y: number }
  | { type: "wheel"; deltaX: number; deltaY: number }
  | { type: "type"; text: string }
  | { type: "keypress"; key: string };

function pickSupportedMime(): string | null {
  if (typeof MediaSource === "undefined") return null;
  for (const candidate of PREFERRED_MIMES) {
    if (MediaSource.isTypeSupported(candidate)) return candidate;
  }
  return null;
}

export function LiveBrowser({
  session,
  children,
  onLive,
  onPoint,
  onInput,
}: {
  session: string | null;
  children: ReactNode;
  onLive: (id: string | null) => void;
  onPoint: (x: number, y: number) => void;
  onInput?: (event: LiveBrowserInputEvent) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [state, setState] = useState("Connecting");
  const [attempt, setAttempt] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [bufferMs, setBufferMs] = useState<number | null>(null);
  const wantSoundRef = useRef(true);
  const volumeRef = useRef(1);
  const autoRetryCountRef = useRef(0);
  const retryTimeoutRef = useRef<number | null>(null);

  const live = Boolean(session) && (state === "Live" || state === "Buffering");

  const dispatchInput = useCallback(
    (ev: LiveBrowserInputEvent) => {
      if (onInput) {
        onInput(ev);
      } else if (ev.type === "click") {
        onPoint(ev.x, ev.y);
      }
    },
    [onInput, onPoint],
  );

  const tryEnableAudio = useCallback(() => {
    const el = player.current;
    if (!el) return;
    wantSoundRef.current = true;
    el.muted = false;
    if (volumeRef.current === 0) {
      volumeRef.current = 1;
      setVolume(1);
    }
    el.volume = volumeRef.current;
    setMuted(false);
    setAudioBlocked(false);
    void el.play().catch(() => {
      if (player.current !== el || !wantSoundRef.current) return;
      // Browser blocked unmuted playback before explicit gesture; keep video playing muted
      el.muted = true;
      setMuted(true);
      setAudioBlocked(true);
      void el.play().catch(() => setState("Play video"));
    });
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const video = player.current;
    if (!session || !video) return;
    const controller = new AbortController();
    const { signal } = controller;
    const mime = pickSupportedMime();
    const source = mime ? new MediaSource() : null;
    const url = source ? URL.createObjectURL(source) : null;
    let last = performance.now();
    let position = -1;
    let stableSince = 0;
    let timer = 0;

    function stop() {
      controller.abort();
      window.clearInterval(timer);
      if (retryTimeoutRef.current !== null) {
        window.clearTimeout(retryTimeoutRef.current);
        retryTimeoutRef.current = null;
      }
      if (url) URL.revokeObjectURL(url);
      video!.pause();
      video!.playbackRate = 1;
      video!.removeAttribute("src");
      video!.load();
      onLive(null);
    }

    function fail(reason = "Video unavailable", allowAutoRetry = true) {
      if (signal.aborted) return;
      stop();
      setState(
        allowAutoRetry &&
          autoRetryCountRef.current < 5 &&
          (reason === "Stream ended" || reason === "Video unavailable")
          ? "Reconnecting"
          : reason,
      );
      setBufferMs(null);
      if (
        allowAutoRetry &&
        reason !== "Preview only" &&
        reason !== "Video unsupported" &&
        autoRetryCountRef.current < 5
      ) {
        autoRetryCountRef.current += 1;
        const delayMs = Math.min(5000, autoRetryCountRef.current * 1000);
        retryTimeoutRef.current = window.setTimeout(() => {
          setState("Reconnecting");
          setAttempt((n) => n + 1);
        }, delayMs);
      }
    }

    async function connect() {
      if (!source || !mime) return fail("Video unsupported", false);
      try {
        const buffer = source.addSourceBuffer(mime);
        const res = await fetch(
          `/api/browser/sessions/${encodeURIComponent(session!)}/video`,
          { signal, cache: "no-store" },
        );
        if (!res.ok || !res.body) {
          return fail(
            res.status === 409 ? "Preview only" : "Video unavailable",
            res.status !== 409,
          );
        }
        const reader = res.body.getReader();
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) return fail("Stream ended", true);
          if (signal.aborted) return;

          const update = async (write: () => void) => {
            if (source.readyState !== "open") return;
            write();
            await new Promise<void>((resolve, reject) => {
              const finish = () => {
                signal.removeEventListener("abort", cancel);
                resolve();
              };
              const cancel = () => {
                buffer.removeEventListener("updateend", finish);
                reject(signal.reason);
              };
              signal.addEventListener("abort", cancel, { once: true });
              buffer.addEventListener("updateend", finish, { once: true });
            });
          };

          if (
            buffer.buffered.length > 0 &&
            video!.currentTime > 7 &&
            video!.currentTime - buffer.buffered.start(0) > 15
          ) {
            const removeEnd = Math.min(
              video!.currentTime - 6,
              buffer.buffered.end(0),
            );
            if (removeEnd > buffer.buffered.start(0)) {
              await update(() =>
                buffer.remove(buffer.buffered.start(0), removeEnd),
              );
            }
          }

          await update(() => buffer.appendBuffer(new Uint8Array(value)));

          if (video!.buffered.length > 0) {
            const start = video!.buffered.start(0);
            const end = video!.buffered.end(video!.buffered.length - 1);
            const lagMs = Math.max(
              0,
              Math.round((end - video!.currentTime) * 1000),
            );
            setBufferMs(lagMs);
            if (end - video!.currentTime > 1.8 && end - 0.35 >= start) {
              video!.currentTime = end - 0.35;
              video!.playbackRate = 1;
            } else if (lagMs > 900 && !video!.paused) {
              video!.playbackRate = 1.06;
            } else if (lagMs < 550) {
              video!.playbackRate = 1;
            }
          }
        }
      } catch {
        fail("Stream interrupted", true);
      }
    }

    setAudioBlocked(false);
    video.muted = !wantSoundRef.current;
    video.volume = volumeRef.current;
    setMuted(video.muted);

    video.addEventListener("error", () => fail("Decoder error", true), {
      signal,
    });
    video.addEventListener(
      "playing",
      () => {
        stableSince = performance.now();
        setState("Live");
        onLive(session);
      },
      { signal },
    );
    video.addEventListener(
      "waiting",
      () => {
        if (!signal.aborted && position > 0) setState("Buffering");
      },
      { signal },
    );
    video.addEventListener(
      "canplay",
      () => {
        void video.play().catch(() => {
          if (signal.aborted) return;
          // Autoplay with audio was blocked by browser policy; immediately start muted
          video.muted = true;
          setMuted(true);
          setAudioBlocked(true);
          void video.play().catch(() => {
            if (!signal.aborted) setState("Play video");
          });
        });
      },
      { once: true, signal },
    );

    timer = window.setInterval(() => {
      if (video.currentTime !== position) {
        if (stableSince && performance.now() - stableSince > 5000)
          autoRetryCountRef.current = 0;
        position = video.currentTime;
        last = performance.now();
      }
      if (video.paused && video.readyState >= 3) return;
      if (performance.now() - last > 12000) fail("Stream timed out", true);
    }, 1000);

    if (source && url) {
      source.addEventListener("sourceopen", () => void connect(), {
        once: true,
        signal,
      });
      video.src = url;
    } else {
      queueMicrotask(() => fail("Video unsupported", false));
    }

    return stop;
  }, [session, onLive, attempt]);

  return (
    <div
      ref={panel}
      tabIndex={live ? 0 : -1}
      aria-label="Live interactive browser viewport"
      onKeyDown={(event) => {
        if (!live) return;
        const targetEl = event.target as HTMLElement | null;
        if (
          targetEl &&
          (targetEl.tagName === "INPUT" ||
            targetEl.tagName === "TEXTAREA" ||
            targetEl.tagName === "BUTTON")
        ) {
          return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) {
          const comboParts: string[] = [];
          if (event.ctrlKey) comboParts.push("Control");
          if (event.altKey) comboParts.push("Alt");
          if (event.metaKey) comboParts.push("Meta");
          if (event.shiftKey) comboParts.push("Shift");
          comboParts.push(event.key.length === 1 ? event.key : event.key);
          event.preventDefault();
          dispatchInput({ type: "keypress", key: comboParts.join("+") });
          return;
        }
        if (SPECIAL_KEYS.has(event.key)) {
          event.preventDefault();
          dispatchInput({
            type: "keypress",
            key: event.key === " " ? "Space" : event.key,
          });
          return;
        }
        if (event.key.length === 1) {
          event.preventDefault();
          dispatchInput({ type: "type", text: event.key });
        }
      }}
      onPaste={(event) => {
        if (!live) return;
        const text = event.clipboardData.getData("text/plain");
        if (text) {
          event.preventDefault();
          dispatchInput({ type: "type", text: text.slice(0, 500) });
        }
      }}
      className="flex flex-col justify-center overflow-hidden rounded-xl border border-cd-line bg-black outline-none focus-within:border-cd-text/60"
    >
      <div className="relative aspect-video max-h-[calc(100dvh-4rem)] w-full">
        {!live && children}
        <video
          ref={player}
          playsInline
          poster="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1280' height='720'%3E%3Crect width='100%25' height='100%25' fill='%23070709'/%3E%3C/svg%3E"
          muted={muted}
          aria-label="Interactive remote browser"
          className={`absolute inset-0 size-full cursor-crosshair object-contain ${live ? "" : "pointer-events-none opacity-0"}`}
          onClick={(event) => {
            panel.current?.focus();
            if (muted && audioBlocked) {
              tryEnableAudio();
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            const scale = Math.min(rect.width / 1280, rect.height / 720);
            const x =
              (event.clientX - rect.left - rect.width / 2) / scale + 640;
            const y =
              (event.clientY - rect.top - rect.height / 2) / scale + 360;
            if (live && x >= 0 && x < 1280 && y >= 0 && y < 720) {
              dispatchInput({ type: "click", x, y });
            }
          }}
          onWheel={(event) => {
            if (!live) return;
            event.preventDefault();
            dispatchInput({
              type: "wheel",
              deltaX: Math.round(event.deltaX),
              deltaY: Math.round(event.deltaY),
            });
          }}
        />
        {live && (muted || audioBlocked) ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              tryEnableAudio();
            }}
            className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-cd-line-strong bg-cd-surface/90 px-3 py-1.5 font-mono text-3xs font-semibold text-cd-text shadow-md backdrop-blur-md transition hover:border-cd-text"
          >
            <VolumeX className="size-3.5" aria-hidden="true" />
            <span>
              {audioBlocked
                ? "Click to Enable Browser Sound"
                : "Audio Muted · Unmute"}
            </span>
          </button>
        ) : null}
      </div>
      {session && (
        <div className="flex flex-wrap items-center gap-3 border-t border-cd-line bg-cd-surface px-3 py-2 text-xs text-cd-text">
          <span
            aria-live="polite"
            className="mr-auto flex items-center gap-2 font-mono"
          >
            <span
              className={`size-2 rounded-full ${
                state === "Live"
                  ? "bg-cd-ok"
                  : state === "Buffering" || state === "Reconnecting"
                    ? "animate-pulse bg-cd-text"
                    : "bg-cd-muted opacity-50"
              }`}
            />
            <span>
              {live
                ? `LIVE · 720p${bufferMs !== null ? ` · ${bufferMs}ms` : ""}`
                : `${state} · Preview`}
            </span>
            {live ? (
              <span className="hidden items-center gap-1 text-3xs text-cd-muted sm:inline-flex">
                <Wifi className="size-3" aria-hidden="true" />
                {muted ? "Muted" : "Audio On"}
              </span>
            ) : null}
          </span>
          {live ? (
            <>
              <span
                title="Click viewport then type or scroll"
                className="hidden items-center gap-1 font-mono text-3xs text-cd-faint md:inline-flex"
              >
                <Keyboard className="size-3" aria-hidden="true" />
                Click + type/scroll
              </span>
              <button
                type="button"
                className="flex items-center gap-1.5 py-1 font-mono text-3xs hover:text-cd-text"
                onClick={() => {
                  const el = player.current;
                  if (!el) return;
                  if (muted) {
                    tryEnableAudio();
                  } else {
                    wantSoundRef.current = false;
                    el.muted = true;
                    setMuted(true);
                    setAudioBlocked(false);
                  }
                }}
              >
                {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                <span>{muted ? "Unmute" : "Mute"}</span>
              </button>
              <input
                className="w-20 accent-current"
                aria-label="Remote volume"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(event) => {
                  const amount = Number(event.target.value);
                  const el = player.current;
                  volumeRef.current = amount;
                  setVolume(amount);
                  if (amount > 0) {
                    wantSoundRef.current = true;
                    setMuted(false);
                    setAudioBlocked(false);
                    if (el) {
                      el.volume = amount;
                      el.muted = false;
                      tryEnableAudio();
                    }
                  } else {
                    wantSoundRef.current = false;
                    setMuted(true);
                    if (el) {
                      el.volume = 0;
                      el.muted = true;
                    }
                  }
                }}
              />
            </>
          ) : state === "Play video" ? (
            <button
              type="button"
              className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs"
              onClick={() =>
                void player.current
                  ?.play()
                  .catch(() => setState("Playback blocked"))
              }
            >
              Play video
            </button>
          ) : (
            state !== "Connecting" && (
              <button
                type="button"
                className="flex items-center gap-1 font-mono text-3xs"
                onClick={() => {
                  autoRetryCountRef.current = 0;
                  setState("Connecting");
                  setAttempt((n) => n + 1);
                }}
              >
                <RotateCw size={13} />
                Retry video
              </button>
            )
          )}
          <button
            type="button"
            aria-label={isFullscreen ? "Exit fullscreen" : "Toggle fullscreen"}
            className="p-1"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void panel.current?.requestFullscreen?.().catch(() => {});
            }}
          >
            {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
          </button>
        </div>
      )}
    </div>
  );
}
