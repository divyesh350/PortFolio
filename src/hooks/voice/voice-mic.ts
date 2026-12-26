export const RECORDER_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/ogg;codecs=opus",
] as const;

export function preferredRecorderMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return RECORDER_MIME_CANDIDATES.find((candidate) =>
    MediaRecorder.isTypeSupported(candidate),
  );
}

export function hasLiveMicTracks(stream: MediaStream | null): boolean {
  if (!stream) return false;
  return stream.getAudioTracks().some((track) => track.readyState === "live");
}

export function audioFilenameForBlob(blob: Blob): string {
  if (blob.type.includes("mp4")) return "voice.mp4";
  if (blob.type.includes("ogg")) return "voice.ogg";
  return "voice.webm";
}

export function recordedBlob(
  chunks: Blob[],
  recorder: MediaRecorder,
  mimeType: string | undefined,
): Blob {
  return new Blob(chunks, {
    type: chunks[0]?.type || recorder.mimeType || mimeType || "audio/webm",
  });
}
