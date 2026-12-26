import { stopAudioElement, revokeObjectUrl } from "./voice-cleanup";

export function playbackEnergyBars(now: number): number[] {
  const t = now * 0.01;
  return Array.from(
    { length: 16 },
    (_, i) => 0.16 + Math.abs(Math.sin(t * 1.2 + i * 0.55)) * 0.72,
  );
}

export function playbackEnergyLevel(now: number): number {
  return 0.35 + Math.abs(Math.sin(now * 0.01)) * 0.45;
}

export function haltPlaybackAudio(
  audio: HTMLAudioElement | null,
  objectUrl: string | null,
): { audio: null; objectUrl: null } {
  stopAudioElement(audio);
  return { audio: null, objectUrl: revokeObjectUrl(objectUrl) };
}

export function supportsMpegMse(): boolean {
  return (
    typeof MediaSource !== "undefined" &&
    MediaSource.isTypeSupported("audio/mpeg")
  );
}
