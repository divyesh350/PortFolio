/**
 * @file media-player-bar.tsx
 * @description Persistent monochrome JARVIS media bar shared across Today, Chat,
 *              Life OS, Brain, and Browser routes. Syncs playback state with
 *              `/api/jarvis/media*`, controls real YouTube IFrame Player events,
 *              handles browser autoplay policies cleanly, and coordinates pause/resume
 *              when JARVIS voice is actively listening or speaking.
 *
 * @author Divyesh
 * @created 2026-12-17
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ListMusic,
  Music,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { MediaActionDto, MediaStateDto } from "@/components/jarvis/types";
import { cn } from "@/lib/cn";

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId?: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayerInstance }) => void;
            onStateChange?: (e: {
              data: number;
              target: YTPlayerInstance;
            }) => void;
            onError?: () => void;
          };
        },
      ) => YTPlayerInstance;
      PlayerState?: {
        UNSTARTED: number;
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayerInstance {
  loadVideoById: (videoId: string) => void;
  cueVideoById: (videoId: string) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  setVolume: (vol: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  destroy: () => void;
}

const SKIP_PATHS = new Set(["/login", "/recruiter"]);

function formatSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

export function MediaPlayerBar() {
  const pathname = usePathname();
  const hiddenRoute =
    pathname === "/browser/test" ||
    !pathname ||
    Array.from(SKIP_PATHS).some(
      (p) => pathname === p || pathname.startsWith(`${p}/`),
    );

  const [state, setState] = useState<MediaStateDto | null>(null);
  const [minimized, setMinimized] = useState(true);
  const [showQueue, setShowQueue] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [progressSec, setProgressSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);

  const stateRef = useRef<MediaStateDto | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const hostElRef = useRef<HTMLDivElement | null>(null);
  const loadedVideoRef = useRef<string | null>(null);
  const duckedByVoiceRef = useRef(false);
  const prevVolumeRef = useRef(80);
  const pendingPlayTimerRef = useRef<number | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const syncServerState = useCallback(async (patch: Partial<MediaStateDto>) => {
    try {
      const res = await fetch("/api/jarvis/media/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const next = (await res.json()) as MediaStateDto;
        setState(next);
      }
    } catch {
      // ignore network blips during playback telemetry
    }
  }, []);

  const runMediaCommand = useCallback(async (command: string) => {
    try {
      const res = await fetch("/api/jarvis/media/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          handled?: boolean;
          mediaState?: MediaStateDto;
          mediaAction?: MediaActionDto;
        };
        if (data.mediaState) {
          setState(data.mediaState);
        } else if (data.mediaAction?.state) {
          setState(data.mediaAction.state);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const applyPlayerAction = useCallback((nextState: MediaStateDto) => {
    const p = playerRef.current;
    const track = nextState.currentTrack;
    if (!p || !track?.videoId) return;

    const vol = typeof nextState.volume === "number" ? nextState.volume : 80;
    p.setVolume(vol);
    if (vol === 0) p.mute();
    else p.unMute();

    if (nextState.status === "stopped") {
      p.stopVideo();
      return;
    }

    if (loadedVideoRef.current !== track.videoId) {
      loadedVideoRef.current = track.videoId;
      if (nextState.status === "playing") {
        p.loadVideoById(track.videoId);
      } else {
        p.cueVideoById(track.videoId);
      }
    } else if (nextState.status === "playing") {
      p.playVideo();
    } else if (nextState.status === "paused") {
      p.pauseVideo();
    }

    if (pendingPlayTimerRef.current) {
      window.clearTimeout(pendingPlayTimerRef.current);
      pendingPlayTimerRef.current = null;
    }
    if (nextState.status === "playing") {
      pendingPlayTimerRef.current = window.setTimeout(() => {
        // If YouTube rejected unclicked autoplay, expose unlock CTA cleanly
        if (stateRef.current?.lastEvent === "player_unstarted") {
          setAutoplayBlocked(true);
        }
      }, 2500);
    }
  }, []);

  // Initial load of shared media state across routes
  useEffect(() => {
    if (hiddenRoute) return;
    let active = true;
    void fetch("/api/jarvis/media", { cache: "no-store" })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const data = (await res.json()) as MediaStateDto;
        if (data.currentTrack && data.status !== "idle") {
          setState(data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [hiddenRoute]);

  // Listen to Chat/Today/Voice turn media events and voice coordination
  useEffect(() => {
    if (hiddenRoute) return;

    const onMediaAction = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          mediaAction?: MediaActionDto;
          mediaState?: MediaStateDto;
        }>
      ).detail;
      const next = detail?.mediaState ?? detail?.mediaAction?.state ?? null;
      if (next) {
        duckedByVoiceRef.current = false;
        setAutoplayBlocked(false);
        setState(next);
        applyPlayerAction(next);
      }
    };

    const onPauseMusic = () => {
      if (stateRef.current?.status === "playing") {
        duckedByVoiceRef.current = true;
        playerRef.current?.pauseVideo();
        setState((prev) =>
          prev ? { ...prev, status: "paused", lastEvent: "voice_duck" } : prev,
        );
        void syncServerState({ status: "paused", lastEvent: "voice_duck" });
      }
    };

    const onStopMusic = () => {
      duckedByVoiceRef.current = false;
      playerRef.current?.stopVideo();
      setState((prev) =>
        prev ? { ...prev, status: "stopped", lastEvent: "stopped" } : prev,
      );
      void syncServerState({ status: "stopped", lastEvent: "stopped" });
    };

    const onVoiceState = (ev: Event) => {
      const vState = (ev as CustomEvent<{ state?: string }>).detail?.state;
      if (vState === "listening" || vState === "speaking") {
        onPauseMusic();
      } else if (vState === "idle" && duckedByVoiceRef.current) {
        duckedByVoiceRef.current = false;
        playerRef.current?.playVideo();
        setState((prev) =>
          prev
            ? { ...prev, status: "playing", lastEvent: "voice_resumed" }
            : prev,
        );
        void syncServerState({ status: "playing", lastEvent: "voice_resumed" });
      }
    };

    window.addEventListener("jarvis:media-action", onMediaAction);
    window.addEventListener("jarvis:pause-music", onPauseMusic);
    window.addEventListener("jarvis:stop-music", onStopMusic);
    window.addEventListener("jarvis:voice-state", onVoiceState);
    return () => {
      window.removeEventListener("jarvis:media-action", onMediaAction);
      window.removeEventListener("jarvis:pause-music", onPauseMusic);
      window.removeEventListener("jarvis:stop-music", onStopMusic);
      window.removeEventListener("jarvis:voice-state", onVoiceState);
    };
  }, [applyPlayerAction, hiddenRoute, syncServerState]);

  // Lazy-load YouTube IFrame API once a track is active
  const activeVideoId = state?.currentTrack?.videoId ?? null;
  useEffect(() => {
    if (hiddenRoute || !activeVideoId || !hostElRef.current) return;

    const mountPlayer = () => {
      if (!window.YT?.Player || !hostElRef.current || playerRef.current) return;
      const curState = stateRef.current;
      loadedVideoRef.current = curState?.currentTrack?.videoId ?? activeVideoId;
      playerRef.current = new window.YT.Player(hostElRef.current, {
        videoId: loadedVideoRef.current,
        playerVars: {
          autoplay: curState?.status === "playing" ? 1 : 0,
          controls: 0,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: ({ target }) => {
            const vol = curState?.volume ?? 80;
            target.setVolume(vol);
            if (vol === 0) target.mute();
            if (stateRef.current?.status === "playing") {
              target.playVideo();
            }
          },
          onStateChange: ({ data, target }) => {
            const PS = window.YT?.PlayerState;
            if (!PS) return;
            if (data === PS.PLAYING) {
              setAutoplayBlocked(false);
              setDurationSec(target.getDuration() || 0);
              setState((prev) =>
                prev
                  ? { ...prev, status: "playing", lastEvent: "playing" }
                  : prev,
              );
              void syncServerState({ status: "playing", lastEvent: "playing" });
            } else if (data === PS.PAUSED) {
              setState((prev) =>
                prev
                  ? { ...prev, status: "paused", lastEvent: "paused" }
                  : prev,
              );
              void syncServerState({ status: "paused", lastEvent: "paused" });
            } else if (data === PS.ENDED) {
              void runMediaCommand("next song");
            } else if (data === PS.UNSTARTED) {
              setState((prev) =>
                prev ? { ...prev, lastEvent: "player_unstarted" } : prev,
              );
            }
          },
          onError: () => {
            if (stateRef.current?.status === "playing") {
              setAutoplayBlocked(true);
            }
          },
        },
      });
    };

    if (window.YT?.Player) {
      mountPlayer();
      return;
    }

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      mountPlayer();
    };
    if (
      !document.querySelector(
        'script[src="https://www.youtube.com/iframe_api"]',
      )
    ) {
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      document.head.appendChild(s);
    }
  }, [activeVideoId, hiddenRoute, runMediaCommand, syncServerState]);

  // Apply subsequent state updates to mounted player & poll progress cleanly
  useEffect(() => {
    if (state) {
      applyPlayerAction(state);
    }
  }, [applyPlayerAction, state]);

  useEffect(() => {
    if (state?.status !== "playing") return;
    const id = window.setInterval(() => {
      const p = playerRef.current;
      if (!p) return;
      try {
        const cur = p.getCurrentTime() || 0;
        const dur = p.getDuration() || 0;
        setProgressSec(cur);
        if (dur > 0) setDurationSec(dur);
      } catch {
        // ignore player destroyed race
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [state?.status]);

  if (hiddenRoute || !state?.currentTrack || state.status === "idle") {
    return null;
  }

  const track = state.currentTrack;
  const queue = state.queue ?? [];
  const volume = typeof state.volume === "number" ? state.volume : 80;
  const isPlaying = state.status === "playing";
  const pct =
    durationSec > 0 ? Math.min(100, (progressSec / durationSec) * 100) : 0;

  const composerCleared =
    pathname === "/chat" ||
    pathname.startsWith("/chat/") ||
    pathname === "/today";

  return (
    <aside
      aria-label="JARVIS Shared Media Player"
      className={cn(
        "jv-media-player fixed right-3 z-30 rounded-xl border border-cd-line-strong bg-cd-surface/95 text-cd-text shadow-xl backdrop-blur-md transition-[width,bottom,padding]",
        composerCleared ? "bottom-20" : "bottom-3",
        minimized
          ? "w-auto max-w-52 px-2.5 py-1"
          : "w-[min(22rem,calc(100%-1.5rem))] p-3",
      )}
    >
      {/* Hidden audio/iframe container kept mounted while track active */}
      <div className="pointer-events-none fixed -bottom-96 -left-96 size-1 overflow-hidden opacity-0">
        <div ref={hostElRef} />
      </div>

      {minimized ? (
        <div className="flex items-center gap-2">
          <Music
            className={cn(
              "size-3.5 shrink-0",
              isPlaying ? "animate-pulse text-cd-ok" : "text-cd-muted",
            )}
            aria-hidden="true"
          />
          <span className="truncate font-mono text-3xs">{track.title}</span>
          <button
            type="button"
            onClick={() => void runMediaCommand(isPlaying ? "pause" : "resume")}
            aria-label={isPlaying ? "Pause music" : "Resume music"}
            className="rounded-sm p-1 hover:bg-cd-bg"
          >
            {isPlaying ? (
              <Pause className="size-3" aria-hidden="true" />
            ) : (
              <Play className="size-3" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setMinimized(false)}
            aria-label="Expand media player"
            className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
          >
            <ChevronDown className="size-3" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-lg border",
                  isPlaying
                    ? "border-cd-ok/50 bg-cd-ok/15 text-cd-ok"
                    : "border-cd-line bg-cd-bg text-cd-muted",
                )}
              >
                <Music className="size-3.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-cd-text">
                  {track.title}
                </div>
                <div className="font-mono text-3xs text-cd-muted uppercase">
                  {state.status} · {formatSec(progressSec)}
                  {durationSec > 0 ? ` / ${formatSec(durationSec)}` : ""}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <a
                href={track.url}
                target="_blank"
                rel="noreferrer"
                aria-label="Open on YouTube"
                className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
              >
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
              <button
                type="button"
                onClick={() => setMinimized(true)}
                aria-label="Minimize media player"
                className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
              >
                <ChevronUp className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Monochrome Progress Line */}
          <div className="h-1 w-full overflow-hidden rounded-full bg-cd-bg">
            <div
              className="h-full bg-cd-text transition-[width] duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>

          {isPlaying && autoplayBlocked ? (
            <button
              type="button"
              onClick={() => {
                setAutoplayBlocked(false);
                playerRef.current?.unMute();
                playerRef.current?.playVideo();
                void syncServerState({
                  status: "playing",
                  lastEvent: "user_unlocked",
                });
              }}
              className="w-full rounded-lg border border-cd-text bg-cd-btn-bg px-2.5 py-1.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
            >
              Tap Play to enable browser audio
            </button>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={queue.length < 2}
                onClick={() => void runMediaCommand("previous song")}
                aria-label="Previous song"
                className="rounded-md border border-cd-line bg-cd-bg p-1.5 text-cd-text hover:border-cd-text disabled:opacity-40"
              >
                <SkipBack className="size-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setAutoplayBlocked(false);
                  if (isPlaying) {
                    playerRef.current?.pauseVideo();
                    void runMediaCommand("pause");
                  } else {
                    playerRef.current?.playVideo();
                    void runMediaCommand("resume");
                  }
                }}
                aria-label={isPlaying ? "Pause" : "Play"}
                className="rounded-md border border-cd-text bg-cd-btn-bg px-2.5 py-1.5 text-cd-btn-ink"
              >
                {isPlaying ? (
                  <Pause className="size-3" aria-hidden="true" />
                ) : (
                  <Play className="size-3" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                disabled={queue.length < 2}
                onClick={() => void runMediaCommand("next song")}
                aria-label="Next song"
                className="rounded-md border border-cd-line bg-cd-bg p-1.5 text-cd-text hover:border-cd-text disabled:opacity-40"
              >
                <SkipForward className="size-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  playerRef.current?.stopVideo();
                  void runMediaCommand("stop the music");
                }}
                aria-label="Stop music"
                className="rounded-md border border-cd-line bg-cd-bg p-1.5 text-cd-muted hover:border-cd-bad hover:text-cd-bad"
              >
                <Square className="size-3" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={volume === 0 ? "Unmute" : "Mute"}
                onClick={() => {
                  const targetVol =
                    volume === 0 ? prevVolumeRef.current || 80 : 0;
                  if (volume > 0) prevVolumeRef.current = volume;
                  playerRef.current?.setVolume(targetVol);
                  if (targetVol === 0) playerRef.current?.mute();
                  else playerRef.current?.unMute();
                  void syncServerState({ volume: targetVol });
                }}
                className="text-cd-muted hover:text-cd-text"
              >
                {volume === 0 ? (
                  <VolumeX className="size-3.5" aria-hidden="true" />
                ) : (
                  <Volume2 className="size-3.5" aria-hidden="true" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={volume}
                aria-label="Music volume"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  playerRef.current?.setVolume(v);
                  if (v === 0) playerRef.current?.mute();
                  else playerRef.current?.unMute();
                  setState((prev) => (prev ? { ...prev, volume: v } : prev));
                }}
                onMouseUp={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  void syncServerState({ volume: v });
                }}
                className="h-1 w-16 accent-cd-text"
              />
              {queue.length > 1 ? (
                <button
                  type="button"
                  onClick={() => setShowQueue((q) => !q)}
                  aria-label="Toggle queue"
                  className={cn(
                    "rounded-md border p-1",
                    showQueue
                      ? "border-cd-text bg-cd-btn-bg text-cd-btn-ink"
                      : "border-cd-line bg-cd-bg text-cd-muted hover:text-cd-text",
                  )}
                >
                  <ListMusic className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {showQueue && queue.length > 0 ? (
            <div className="max-h-32 space-y-1 overflow-y-auto border-t border-cd-line pt-2">
              {queue.map((qItem, qIdx) => {
                const isCur = qItem.videoId === track.videoId;
                return (
                  <button
                    key={`${qItem.videoId}-${qIdx}`}
                    type="button"
                    onClick={() =>
                      void syncServerState({
                        currentIndex: qIdx,
                        status: "playing",
                        lastEvent: "queue_select",
                      })
                    }
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left font-mono text-3xs",
                      isCur
                        ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                        : "text-cd-muted hover:bg-cd-bg hover:text-cd-text",
                    )}
                  >
                    <span className="truncate">
                      {qIdx + 1}. {qItem.title}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      )}
    </aside>
  );
}
