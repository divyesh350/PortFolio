/**
 * @file intent-router.ts
 * @description Minimal TypeScript parity for JARVIS v12 M1 BrowserIntentRouter.
 *              Classifies browser-directed prompts into Smart Disambiguation,
 *              External Native Launch, or Docker Browser (routing to FastAPI).
 *
 * @responsibilities
 * - Detect URLs, media/DRM services (Spotify, Netflix, YouTube Music), and explicit overrides.
 * - Build canonical safe HTTPS search URLs for disambiguation chips.
 *
 * @dependencies
 * - None (pure TypeScript utilities)
 *
 * @usedBy
 * - src/app/api/jarvis/chat/route.ts
 * - tests/jarvis-v12-m1-glassbox-browser.test.ts
 *
 * @author Divyesh
 * @created 2026-12-09
 */

export type BrowserLaunchDefault = "ask" | "docker" | "external";

export interface BrowserIntentDecision {
  action: "none" | "ask_disambiguation" | "open_external" | "start_docker";
  targetUrl: string | null;
  siteLabel: string;
  reason: string;
  isMediaOrDrm: boolean;
  objective: string;
}

const URL_RE = /https?:\/\/[^\s<>"'`\]()]+/i;
const DOCKER_OVERRIDE_RE =
  /\b(?:in\s+docker|docker\s+browser|docker\s+chromium|live\s+view|live\s+browser|embedded\s+browser|sandbox\s+browser|headless)\b/i;
const EXTERNAL_OVERRIDE_RE =
  /\b(?:in\s+my\s+(?:own\s+)?browser|my\s+browser|native\s+app|desktop\s+app|new\s+tab|external\s+browser|open\s+app)\b/i;
const BROWSER_VERB_RE =
  /\b(?:open|launch|visit|go\s+to|navigate|browse|play|watch|listen|check|compare|fill|apply)\b/i;

const MEDIA_SERVICES: Array<{
  pattern: RegExp;
  label: string;
  baseUrl: string;
}> = [
  {
    pattern: /\bspotify\b/i,
    label: "Spotify",
    baseUrl: "https://open.spotify.com",
  },
  {
    pattern: /\byoutube\s+music\b/i,
    label: "YouTube Music",
    baseUrl: "https://music.youtube.com",
  },
  {
    pattern: /\byoutube\b/i,
    label: "YouTube",
    baseUrl: "https://www.youtube.com",
  },
  {
    pattern: /\bnetflix\b/i,
    label: "Netflix",
    baseUrl: "https://www.netflix.com",
  },
  {
    pattern: /\bprime\s+video\b/i,
    label: "Prime Video",
    baseUrl: "https://www.primevideo.com",
  },
  {
    pattern: /\bhotstar\b/i,
    label: "Hotstar",
    baseUrl: "https://www.hotstar.com",
  },
  {
    pattern: /\bsoundcloud\b/i,
    label: "SoundCloud",
    baseUrl: "https://soundcloud.com",
  },
];

const MEDIA_DRM_DOMAINS = new Set([
  "open.spotify.com",
  "spotify.com",
  "www.spotify.com",
  "music.youtube.com",
  "www.youtube.com",
  "youtube.com",
  "www.netflix.com",
  "netflix.com",
  "www.primevideo.com",
  "primevideo.com",
  "www.hotstar.com",
  "hotstar.com",
  "soundcloud.com",
]);

function extractMediaQuery(userInput: string, serviceName: string): string {
  const escaped = serviceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let cleaned = userInput.replace(
    new RegExp(
      `\\b(?:open\\s+(?:the\\s+)?browser(?:\\s+then)?|open\\s+${escaped})\\b`,
      "gi",
    ),
    "",
  );
  cleaned = cleaned.replace(/^\s*(?:and|then|,)+\s*/i, "").trim();
  const match =
    /\b(?:play|listen\s+to|search(?:\s+for)?|watch|stream)\s+(.+?)(?:\s+on\s+(?:spotify|youtube(?:\s+music)?|netflix|soundcloud))?(?:\s+in\s+(?:docker|my\s+browser|browser).*)?$/i.exec(
      cleaned,
    );
  const raw = match?.[1] ?? cleaned;
  return raw
    .replace(
      new RegExp(
        `\\b(?:in\\s+(?:docker|my\\s+(?:own\\s+)?browser|live\\s+view)|on\\s+${escaped})\\b`,
        "gi",
      ),
      "",
    )
    .replace(/\s+/g, " ")
    .replace(/^[ .,!?"']+|[ .,!?"']+$/g, "");
}

function buildServiceUrl(
  baseUrl: string,
  serviceName: string,
  query: string,
): string {
  if (!query) return baseUrl;
  if (serviceName === "Spotify") {
    return `https://open.spotify.com/search/${encodeURIComponent(query)}`;
  }
  if (serviceName === "YouTube Music") {
    return `https://music.youtube.com/search?q=${encodeURIComponent(query)}`;
  }
  if (serviceName === "YouTube") {
    return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  }
  if (serviceName === "SoundCloud") {
    return `https://soundcloud.com/search?q=${encodeURIComponent(query)}`;
  }
  return baseUrl;
}

export function classifyBrowserIntent(
  userInput: string,
  browserLaunchDefault: BrowserLaunchDefault = "ask",
): BrowserIntentDecision {
  const text = userInput.trim();
  if (!text) {
    return {
      action: "none",
      targetUrl: null,
      siteLabel: "Web",
      reason: "Empty prompt.",
      isMediaOrDrm: false,
      objective: "",
    };
  }

  const urlMatch = URL_RE.exec(text);
  const explicitUrl = urlMatch?.[0]?.replace(/[.,;!?)'"]+$/, "") ?? null;
  const hasDockerOverride = DOCKER_OVERRIDE_RE.test(text);
  const hasExternalOverride = EXTERNAL_OVERRIDE_RE.test(text);
  const hasBrowserWord = /\bbrowser\b/i.test(text);

  let siteLabel = "Website";
  let targetUrl = explicitUrl;
  let isMediaOrDrm = false;

  if (explicitUrl) {
    try {
      const host = new URL(explicitUrl).hostname.toLowerCase();
      siteLabel = host || "Website";
      isMediaOrDrm = MEDIA_DRM_DOMAINS.has(host);
    } catch {
      targetUrl = null;
    }
  } else {
    for (const svc of MEDIA_SERVICES) {
      if (svc.pattern.test(text)) {
        siteLabel = svc.label;
        isMediaOrDrm = true;
        targetUrl = buildServiceUrl(
          svc.baseUrl,
          svc.label,
          extractMediaQuery(text, svc.label),
        );
        break;
      }
    }
  }

  if (!targetUrl) {
    if (hasBrowserWord && BROWSER_VERB_RE.test(text)) {
      return {
        action: hasDockerOverride
          ? "start_docker"
          : hasExternalOverride
            ? "open_external"
            : "ask_disambiguation",
        targetUrl: "https://www.google.com",
        siteLabel: "Web Browser",
        reason: "Choose where to launch your browser session.",
        isMediaOrDrm: false,
        objective: text.slice(0, 400),
      };
    }
    return {
      action: "none",
      targetUrl: null,
      siteLabel: "Web",
      reason: "No browser target detected.",
      isMediaOrDrm: false,
      objective: "",
    };
  }

  if (hasExternalOverride && !hasDockerOverride) {
    return {
      action: "open_external",
      targetUrl,
      siteLabel,
      reason: `Opening ${siteLabel} in your own browser or app.`,
      isMediaOrDrm,
      objective: text.slice(0, 400),
    };
  }

  if (hasDockerOverride) {
    return {
      action: "start_docker",
      targetUrl,
      siteLabel,
      reason: `Docker live browser requested for ${siteLabel}.`,
      isMediaOrDrm,
      objective: text.slice(0, 400),
    };
  }

  if (browserLaunchDefault === "external") {
    return {
      action: "open_external",
      targetUrl,
      siteLabel,
      reason: `Browser preference is set to external native browser for ${siteLabel}.`,
      isMediaOrDrm,
      objective: text.slice(0, 400),
    };
  }

  if (isMediaOrDrm || browserLaunchDefault === "ask") {
    return {
      action: "ask_disambiguation",
      targetUrl,
      siteLabel,
      reason: isMediaOrDrm
        ? `Playing audio/DRM content on ${siteLabel} works best in your own browser or app; Docker Chromium runs sandboxed and muted.`
        : `Choose whether to open ${siteLabel} in your own browser or in an isolated Docker Chromium live session.`,
      isMediaOrDrm,
      objective: text.slice(0, 400),
    };
  }

  return {
    action: "start_docker",
    targetUrl,
    siteLabel,
    reason: `Routing ${siteLabel} to Docker Chromium.`,
    isMediaOrDrm,
    objective: text.slice(0, 400),
  };
}
