"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Maximize, Volume2, VolumeX, RotateCw } from "lucide-react";

const mime = 'video/mp4; codecs="avc1.42C01F, mp4a.40.2"';

export function LiveBrowser({
  session,
  children,
  onLive,
  onPoint,
}: {
  session: string | null;
  children: ReactNode;
  onLive: (id: string | null) => void;
  onPoint: (x: number, y: number) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [state, setState] = useState("Connecting");
  const [attempt, setAttempt] = useState(0);
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(1);
  const live = Boolean(session) && state === "Live";
  useEffect(() => {
    const video = player.current;
    if (!session || !video) return;
    const controller = new AbortController();
    const { signal } = controller;
    const source =
      typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(mime)
        ? new MediaSource()
        : null;
    const url = source ? URL.createObjectURL(source) : null;
    let last = performance.now();
    let position = -1;
    let timer = 0;
    function stop() {
      controller.abort();
      window.clearInterval(timer);
      if (url) URL.revokeObjectURL(url);
      video!.pause();
      video!.removeAttribute("src");
      video!.load();
      onLive(null);
    }
    function fail(reason = "Video unavailable") {
      if (signal.aborted) return;
      stop();
      setState(reason);
    }
    async function connect() {
      if (!source) return fail("Video unsupported");
      try {
        const buffer = source.addSourceBuffer(mime);
        const res = await fetch(
          `/api/browser/sessions/${encodeURIComponent(session!)}/video`,
          { signal, cache: "no-store" },
        );
        if (!res.ok || !res.body)
          return fail(
            res.status === 409 ? "Preview only" : "Video unavailable",
          );
        const reader = res.body.getReader();
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) return fail("Stream ended");
          if (signal.aborted) return;
          // Only read as quickly as the decoder accepts data.
          const update = async (write: () => void) => {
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
            buffer.buffered.length &&
            video!.currentTime - buffer.buffered.start(0) > 15
          )
            await update(() => buffer.remove(0, video!.currentTime - 6));
          await update(() => buffer.appendBuffer(new Uint8Array(value)));
          if (video!.buffered.length) {
            const end = video!.buffered.end(video!.buffered.length - 1);
            if (end - video!.currentTime > 1.4) video!.currentTime = end - 0.35;
          }
        }
      } catch {
        fail();
      }
    }
    video.muted = true;
    video.addEventListener("error", () => fail(), { signal });
    video.addEventListener(
      "playing",
      () => {
        setState("Live");
        onLive(session);
      },
      { signal },
    );
    video.addEventListener(
      "canplay",
      () => {
        void video.play().catch(() => {
          if (!signal.aborted) setState("Play video");
        });
      },
      { once: true, signal },
    );
    timer = window.setInterval(() => {
      if (video.currentTime !== position) {
        position = video.currentTime;
        last = performance.now();
      }
      if (performance.now() - last > 10000) fail("Stream timed out");
    }, 1000);
    if (source && url) {
      source.addEventListener("sourceopen", () => void connect(), {
        once: true,
        signal,
      });
      video.src = url;
    } else queueMicrotask(() => fail("Video unsupported"));
    return stop;
  }, [session, onLive, attempt]);
  return (
    <div
      ref={panel}
      className="flex flex-col justify-center overflow-hidden rounded-xl border border-cd-line bg-black"
    >
      <div className="relative aspect-video max-h-[calc(100dvh-4rem)] w-full">
        {!live && children}
        <video
          ref={player}
          playsInline
          muted={muted}
          aria-label="Interactive remote browser"
          className={`absolute inset-0 size-full cursor-crosshair object-contain ${live ? "" : "pointer-events-none opacity-0"}`}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const scale = Math.min(rect.width / 1280, rect.height / 720);
            const x =
              (event.clientX - rect.left - rect.width / 2) / scale + 640;
            const y =
              (event.clientY - rect.top - rect.height / 2) / scale + 360;
            if (live && x >= 0 && x < 1280 && y >= 0 && y < 720) onPoint(x, y);
          }}
        />
      </div>
      {session && (
        <div className="flex flex-wrap items-center gap-3 border-t border-cd-line bg-cd-surface px-3 py-2 text-xs text-cd-text">
          <span
            aria-live="polite"
            className="mr-auto flex items-center gap-2 font-mono"
          >
            <span
              className={`size-2 rounded-full bg-current ${live ? "" : "opacity-40"}`}
            />
            {live ? "LIVE · 720p" : state + " · Preview"}
          </span>
          {live ? (
            <>
              <button
                type="button"
                className="flex items-center gap-2 py-1"
                onClick={() => {
                  const el = player.current;
                  if (!el) return;
                  if (muted && volume === 0) {
                    el.volume = 1;
                    setVolume(1);
                  }
                  el.muted = !muted;
                  setMuted(!muted);
                  void el.play().catch(() => setState("Play video"));
                }}
              >
                {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                {muted ? "Enable sound" : "Mute"}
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
                  if (!el) return;
                  el.volume = amount;
                  el.muted = !amount;
                  setVolume(amount);
                  setMuted(!amount);
                }}
              />
            </>
          ) : state === "Play video" ? (
            <button
              type="button"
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
                className="flex items-center gap-1"
                onClick={() => {
                  setMuted(true);
                  setState("Connecting");
                  setAttempt((n) => n + 1);
                }}
              >
                <RotateCw size={14} />
                Retry video
              </button>
            )
          )}
          <button
            type="button"
            aria-label="Toggle fullscreen"
            className="p-1"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void panel.current?.requestFullscreen?.().catch(() => {});
            }}
          >
            <Maximize size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
