export function stopMediaTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export function clearWindowTimer(
  timerId: number | null,
  kind: "timeout" | "interval",
): null {
  if (timerId === null) return null;
  if (kind === "timeout") window.clearTimeout(timerId);
  else window.clearInterval(timerId);
  return null;
}

export function revokeObjectUrl(url: string | null): null {
  if (url) URL.revokeObjectURL(url);
  return null;
}

export function stopAudioElement(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  audio.onplaying = null;
  audio.onended = null;
  audio.onerror = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}
