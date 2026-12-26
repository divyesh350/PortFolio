export function bargeInEnergyThreshold(
  minEnergy: number,
  noiseFloor: number,
): number {
  return Math.max(minEnergy, noiseFloor * 2.8 + 0.04);
}

export function bargeInSustained(
  voiceEnergy: number,
  threshold: number,
  speechAboveSince: number,
  now: number,
  sustainMs: number,
): { speechAboveSince: number; triggered: boolean } {
  if (voiceEnergy < threshold) {
    return { speechAboveSince: 0, triggered: false };
  }
  const started = speechAboveSince === 0 ? now : speechAboveSince;
  return {
    speechAboveSince: started,
    triggered: now - started >= sustainMs,
  };
}
