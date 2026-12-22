"use client";
import { useEffect, useRef, useState } from "react";

type Recognition = {
  start(): void;
  abort(): void;
  onresult: (event: {
    results: ArrayLike<ArrayLike<{ transcript: string }>>;
  }) => void;
  onerror: () => void;
  onend: () => void;
};
export function TestVoice({
  onText,
  answer,
}: {
  onText: (s: string) => void;
  answer: string;
}) {
  const mic = useRef<Recognition | null>(null);
  const [message, setMessage] = useState("");
  useEffect(
    () => () => {
      mic.current?.abort();
      window.speechSynthesis?.cancel();
    },
    [],
  );
  function listen() {
    const api = window as Window & {
      SpeechRecognition?: new () => Recognition;
      webkitSpeechRecognition?: new () => Recognition;
    };
    const Engine = api.SpeechRecognition ?? api.webkitSpeechRecognition;
    if (!Engine)
      return setMessage(
        "Speech recognition unavailable. Type a message instead.",
      );
    if (mic.current) return;
    const rec = new Engine();
    mic.current = rec;
    rec.onresult = (e) => {
      const text = e.results[0]?.[0]?.transcript;
      if (!text) return setMessage("No speech detected.");
      onText(text);
      setMessage("Review the transcript before sending.");
    };
    rec.onerror = () =>
      setMessage(
        "Could not transcribe. Check microphone permission and connectivity.",
      );
    rec.onend = () => {
      mic.current = null;
      setMessage((old) => (old === "Listening…" ? "Stopped" : old));
    };
    try {
      rec.start();
      setMessage("Listening…");
    } catch {
      mic.current = null;
      setMessage("Microphone unavailable.");
    }
  }
  function speak() {
    if (!window.speechSynthesis)
      return setMessage("Speech output unavailable.");
    window.speechSynthesis.cancel();
    const speech = new SpeechSynthesisUtterance(answer);
    const start = performance.now();
    speech.onstart = () =>
      setMessage(
        "Playback started in " + Math.round(performance.now() - start) + " ms",
      );
    speech.onerror = () => setMessage("Playback stopped or unavailable.");
    window.speechSynthesis.speak(speech);
  }
  return (
    <div className="space-y-2 text-sm">
      <p>Browser voice · Your browser may send audio to its speech service.</p>
      <div className="flex flex-wrap gap-3">
        <button onClick={listen}>Dictate</button>
        <button disabled={!answer} onClick={speak}>
          Read latest answer
        </button>
        <button
          onClick={() => {
            mic.current?.abort();
            window.speechSynthesis?.cancel();
          }}
        >
          Stop
        </button>
      </div>
      <span role="status">{message}</span>
    </div>
  );
}
