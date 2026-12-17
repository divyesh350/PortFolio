"use client";

import { useEffect, useState } from "react";

export function RequestActions({
  text,
  send,
  openProfile,
  busy,
  latest,
}: {
  text: string;
  send: (prompt: string) => void;
  openProfile?: () => void;
  busy: boolean;
  latest: boolean;
}) {
  const [activeTrack, setActiveTrack] = useState<string | null>(null);
  useEffect(() => {
    if (!activeTrack) return;
    const stop = () => setActiveTrack(null);
    window.addEventListener("jarvis:stop-music", stop);
    return () => window.removeEventListener("jarvis:stop-music", stop);
  }, [activeTrack]);
  const button =
    "inline-flex min-h-11 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 border border-cd-line-strong bg-cd-bg px-3 py-2 text-sm text-cd-text hover:border-cd-text disabled:opacity-50";
  if (text.startsWith("Open Job Applier Profile"))
    return (
      <div className="mt-3">
        {openProfile ? (
          <button className={button} type="button" onClick={openProfile}>
            Update profile
          </button>
        ) : (
          <a className={button} href="/browser#profile">
            Update profile
          </a>
        )}
      </div>
    );
  if (
    /^Your (open|completed) tasks/.test(text) &&
    latest &&
    text.includes("1. ")
  )
    return (
      <button
        type="button"
        disabled={busy}
        className={button}
        onClick={() => send("Show task details")}
      >
        Show task details
      </button>
    );
  if (text.startsWith("Choose a listing to prepare")) {
    const urls = text
      .split("\n")
      .filter((line) =>
        /^https:\/\/(jobs\.lever\.co|(?:job-)?boards\.greenhouse\.io)\/[\w./%-]+$/.test(
          line,
        ),
      );
    return (
      <div className="mt-3 grid gap-2">
        {urls.map((url, i) => (
          <div key={url} className="flex flex-wrap items-center gap-3">
            <a href={url} target="_blank" rel="noreferrer">
              View job {i + 1}
            </a>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => send("Apply for this job " + url)}
            >
              Prepare application {i + 1}
            </button>
          </div>
        ))}
      </div>
    );
  }
  const id =
    text.startsWith("Music match for ") &&
    text.match(/\nhttps:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})$/)?.[1];
  const playing = activeTrack === id;
  if (id)
    return (
      <div className="mt-3 space-y-2">
        {playing && (
          <iframe
            className="aspect-video w-full rounded-xl"
            title="Music player"
            allow="autoplay; encrypted-media"
            src={"https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1"}
          />
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={button}
            onClick={() => {
              window.dispatchEvent(new Event("jarvis:stop-music"));
              setActiveTrack(playing ? null : id);
            }}
          >
            {playing ? "Stop" : "Play here"}
          </button>
          <a
            target="_blank"
            rel="noreferrer"
            href={"https://www.youtube.com/watch?v=" + id}
          >
            Open YouTube
          </a>
        </div>
      </div>
    );
  if (
    text.startsWith("I couldn't verify a track.") &&
    text.includes("https://www.youtube.com/results?search_query=")
  )
    return (
      <a
        target="_blank"
        rel="noreferrer"
        href={
          "https://www.youtube.com/results?search_query=" +
          text.split("search_query=").pop()
        }
      >
        Search YouTube
      </a>
    );
  return null;
}
