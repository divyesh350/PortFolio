import * as THREE from "three";

const CSS_FALLBACK_HEX: Record<string, string> = {
  "--color-primary": "#c8102e",
  "--color-red": "#c8102e",
  "--color-gold": "#b99a5b",
  "--color-arc": "#9fe8ff",
  "--color-bg": "#0a0a0c",
  "--color-scene-studio": "#0c090b",
  "--color-iron-shell": "#b0101f",
  "--color-iron-trim": "#d8aa4e",
  "--color-iron-shadow": "#1a1214",
  "--color-iron-eye": "#dffcff",
  "--color-light-warm": "#fff1dd",
  "--color-light-rim-hot": "#ff3344",
  "--color-rim-red": "#ff2a3a",
  "--color-light-key": "#ffe6c0",
  "--color-light-ambient": "#5a3a44",
  "--color-particle": "#e0b46a",
  "--color-on-difference": "#ffffff",
};

function readCssColor(variable: string): string {
  if (typeof window === "undefined") {
    return CSS_FALLBACK_HEX[variable] ?? "#ffffff";
  }

  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(variable)
    .trim();

  return value || (CSS_FALLBACK_HEX[variable] ?? "#ffffff");
}

export function cssVarToHex(variable: string): number {
  return new THREE.Color(readCssColor(variable)).getHex();
}
