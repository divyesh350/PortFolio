/**
 * @file places-service.ts
 * @description Google Places API (New) text search for JARVIS.
 *              API key is the default. OAuth is optional and needs a Cloud project id.
 *              There is no has-no-website filter, so that check runs after the response.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { createHash } from "node:crypto";
import { getGoogleAccessToken } from "../google/google-auth";
import { recordApiUsage } from "../usage-log";
import { getJarvisSettings } from "../voice-settings-repository";
import {
  DEFAULT_PLACES_AUTH_MODE,
  PLACES_AUTH_MODES,
  type PlacesAuthMode,
} from "../browser/constants";
import { resolvePlacesApiKey } from "./places-secret-service";

const SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
const MAX_PAGES = 3;

export interface PlacesResult {
  id: string;
  name: string;
  area: string;
  rating: number | null;
  ratingCount: number | null;
  phone: string | null;
  mapsUrl: string | null;
  websiteUri: string | null;
  websiteLabel: "Website on Google" | "No website on Google";
}

export interface PlacesSearchPayload {
  status: "ok" | "empty" | "setup_required";
  query: string;
  filters: Record<string, unknown>;
  totalScanned: number;
  results: PlacesResult[];
  estimatedCalls: number;
  message?: string;
}

export interface PlacesSearchInput {
  textQuery: string;
  includedType?: string;
  location?: string;
  minRating?: number;
  pageSize?: number;
  maxPages?: number;
  requireNoWebsite?: boolean;
}

type PlacesAuthChoice =
  | { kind: "api_key"; apiKey: string }
  | { kind: "oauth"; accessToken: string; projectId: string }
  | { kind: "setup"; message: string };

interface PlacesDeps {
  fetchImpl?: typeof fetch;
  resolveAuth?: () => Promise<PlacesAuthChoice>;
  redis?: {
    get(key: string): Promise<unknown>;
    set(key: string, value: string, opts?: { ex?: number }): Promise<unknown>;
  } | null;
}

export function normalizePlacesAuthMode(raw: unknown): PlacesAuthMode {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return PLACES_AUTH_MODES.includes(value as PlacesAuthMode)
    ? (value as PlacesAuthMode)
    : DEFAULT_PLACES_AUTH_MODE;
}

export function buildPlacesFieldMask(purpose: "test" | "search"): string {
  if (purpose === "test") return "places.id";
  return [
    "places.id",
    "places.displayName",
    "places.formattedAddress",
    "places.googleMapsUri",
    "places.websiteUri",
    "places.nationalPhoneNumber",
    "places.rating",
    "places.userRatingCount",
    "nextPageToken",
  ].join(",");
}

export function websiteOnGoogleLabel(
  websiteUri: string | null | undefined,
): PlacesResult["websiteLabel"] {
  return websiteUri && websiteUri.trim()
    ? "Website on Google"
    : "No website on Google";
}

export function choosePlacesAuth(input: {
  mode: PlacesAuthMode;
  apiKey: string | null;
  accessToken: string | null;
  projectId: string | null;
}): PlacesAuthChoice {
  const key = input.apiKey?.trim() || null;
  const token = input.accessToken?.trim() || null;
  const project = input.projectId?.trim() || null;
  const oauthReady = Boolean(token && project);
  if (input.mode === "api_key") {
    return key
      ? { kind: "api_key", apiKey: key }
      : {
          kind: "setup",
          message:
            "Add a Places API key on Connections, or switch Preferences to Google sign-in.",
        };
  }
  if (input.mode === "oauth") {
    if (oauthReady && token && project) {
      return { kind: "oauth", accessToken: token, projectId: project };
    }
    return {
      kind: "setup",
      message:
        "Places OAuth needs a Cloud project id and a fresh Google consent that includes Places.",
    };
  }
  if (key) return { kind: "api_key", apiKey: key };
  if (oauthReady && token && project) {
    return { kind: "oauth", accessToken: token, projectId: project };
  }
  return {
    kind: "setup",
    message: "Add a Places API key, or connect Google with a Cloud project id.",
  };
}

function clampPageSize(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 20;
  return Math.max(1, Math.min(20, Math.floor(value)));
}

function clampMaxPages(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MAX_PAGES;
  return Math.max(1, Math.min(MAX_PAGES, Math.floor(value)));
}

interface RawPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  googleMapsUri?: string;
  websiteUri?: string;
  nationalPhoneNumber?: string;
  rating?: number;
  userRatingCount?: number;
}

function mapPlace(raw: RawPlace): PlacesResult | null {
  const name = raw.displayName?.text?.trim() || "";
  const id = raw.id?.trim() || "";
  if (!name || !id) return null;
  const websiteUri = raw.websiteUri?.trim() || null;
  return {
    id,
    name,
    area: raw.formattedAddress?.trim() || "",
    rating: typeof raw.rating === "number" ? raw.rating : null,
    ratingCount:
      typeof raw.userRatingCount === "number" ? raw.userRatingCount : null,
    phone: raw.nationalPhoneNumber?.trim() || null,
    mapsUrl: raw.googleMapsUri?.trim() || null,
    websiteUri,
    websiteLabel: websiteOnGoogleLabel(websiteUri),
  };
}

async function defaultAuth(): Promise<PlacesAuthChoice> {
  const settings = await getJarvisSettings();
  const mode = normalizePlacesAuthMode(settings.placesAuthMode);
  const apiKey = await resolvePlacesApiKey();
  let accessToken: string | null = null;
  if (mode !== "api_key") {
    try {
      accessToken = await getGoogleAccessToken();
    } catch {
      accessToken = null;
    }
  }
  return choosePlacesAuth({
    mode,
    apiKey,
    accessToken,
    projectId: settings.googleCloudProjectId ?? null,
  });
}

function cacheKey(input: PlacesSearchInput): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex")
    .slice(0, 24);
  return `jarvis:places:q:${digest}`;
}

export async function searchPlaces(
  input: PlacesSearchInput,
  deps?: PlacesDeps,
): Promise<PlacesSearchPayload> {
  const textQuery = input.textQuery.trim();
  const filters = {
    includedType: input.includedType?.trim() || null,
    location: input.location?.trim() || null,
    minRating: input.minRating ?? null,
    requireNoWebsite: Boolean(input.requireNoWebsite),
    pageSize: clampPageSize(input.pageSize),
    maxPages: clampMaxPages(input.maxPages),
  };
  const emptyBase = {
    query: textQuery,
    filters,
    totalScanned: 0,
    results: [] as PlacesResult[],
    estimatedCalls: 0,
  };
  if (!textQuery) {
    return {
      ...emptyBase,
      status: "empty",
      message: "A search query is required.",
    };
  }

  const cached = await readCache(
    deps?.redis,
    cacheKey({ ...input, textQuery }),
  );
  if (cached) return cached;

  const auth = await (deps?.resolveAuth ?? defaultAuth)();
  if (auth.kind === "setup") {
    return { ...emptyBase, status: "setup_required", message: auth.message };
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const pageSize = filters.pageSize;
  const maxPages = filters.maxPages;
  const scanned: PlacesResult[] = [];
  let pageToken: string | undefined;
  let calls = 0;
  const started = Date.now();
  let statusCode = 200;

  try {
    for (let page = 0; page < maxPages; page += 1) {
      const body: Record<string, unknown> = {
        textQuery: filters.location
          ? `${textQuery} in ${filters.location}`
          : textQuery,
        pageSize,
      };
      if (filters.includedType) body.includedType = filters.includedType;
      if (typeof filters.minRating === "number")
        body.minRating = filters.minRating;
      if (pageToken) body.pageToken = pageToken;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Goog-FieldMask": buildPlacesFieldMask("search"),
      };
      if (auth.kind === "api_key") headers["X-Goog-Api-Key"] = auth.apiKey;
      else {
        headers.Authorization = `Bearer ${auth.accessToken}`;
        headers["X-Goog-User-Project"] = auth.projectId;
      }
      const response = await fetchImpl(SEARCH_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      calls += 1;
      statusCode = response.status;
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        recordApiUsage({
          surface: "search",
          operation: "web_search",
          provider: "google_places",
          model: "places.searchText",
          latencyMs: Date.now() - started,
          statusCode,
          errorMessage: detail.slice(0, 180),
        });
        return {
          ...emptyBase,
          estimatedCalls: calls,
          status:
            response.status === 401 || response.status === 403
              ? "setup_required"
              : "empty",
          message:
            response.status === 401 || response.status === 403
              ? "Google refused the Places credential. Check the key or OAuth project on Connections."
              : `Places search failed (HTTP ${response.status}).`,
        };
      }
      const json = (await response.json()) as {
        places?: RawPlace[];
        nextPageToken?: string;
      };
      for (const place of json.places ?? []) {
        const mapped = mapPlace(place);
        if (mapped) scanned.push(mapped);
      }
      pageToken = json.nextPageToken;
      if (!pageToken) break;
    }
  } catch {
    return {
      ...emptyBase,
      estimatedCalls: calls,
      status: "empty",
      message: "Places search did not respond.",
    };
  }

  recordApiUsage({
    surface: "search",
    operation: "web_search",
    provider: "google_places",
    model: "places.searchText",
    latencyMs: Date.now() - started,
    statusCode,
  });

  const results = filters.requireNoWebsite
    ? scanned.filter((place) => !place.websiteUri)
    : scanned;
  const payload: PlacesSearchPayload = {
    status: results.length > 0 ? "ok" : "empty",
    query: textQuery,
    filters,
    totalScanned: scanned.length,
    results,
    estimatedCalls: calls,
    ...(results.length === 0
      ? {
          message: filters.requireNoWebsite
            ? "No places matched those filters. Website on Google was checked after the search; this is not a verified absence."
            : "No places matched those filters.",
        }
      : {}),
  };
  await writeCache(deps?.redis, cacheKey({ ...input, textQuery }), payload);
  return payload;
}

async function readCache(
  redis: PlacesDeps["redis"],
  key: string,
): Promise<PlacesSearchPayload | null> {
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    const parsed =
      typeof raw === "string" ? (JSON.parse(raw) as PlacesSearchPayload) : null;
    if (parsed && (parsed.status === "ok" || parsed.status === "empty"))
      return parsed;
  } catch {
    return null;
  }
  return null;
}

async function writeCache(
  redis: PlacesDeps["redis"],
  key: string,
  payload: PlacesSearchPayload,
): Promise<void> {
  if (!redis || payload.status === "setup_required") return;
  try {
    await redis.set(key, JSON.stringify(payload), { ex: 600 });
  } catch {
    // Cache miss is fine.
  }
}

export function placesPayloadFromToolResults(
  tools: Array<{ name: string; result: unknown }>,
): PlacesSearchPayload | null {
  for (let index = tools.length - 1; index >= 0; index -= 1) {
    const tool = tools[index];
    if (
      !tool ||
      tool.name !== "placesSearch" ||
      !tool.result ||
      typeof tool.result !== "object"
    ) {
      continue;
    }
    const result = tool.result as PlacesSearchPayload;
    if (
      result.status === "ok" ||
      result.status === "empty" ||
      result.status === "setup_required"
    ) {
      return result;
    }
  }
  return null;
}

export async function testPlacesKey(input: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; detail: string }> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    return { ok: false, status: 0, detail: "Save a Places API key first." };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": buildPlacesFieldMask("test"),
      },
      body: JSON.stringify({ textQuery: "cafe", pageSize: 1 }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        detail: `Places rejected the key (HTTP ${response.status}). Nothing was marked verified.`,
      };
    }
    return {
      ok: true,
      status: response.status,
      detail: "Places accepted a place-id lookup.",
    };
  } catch {
    return {
      ok: false,
      status: 0,
      detail: "Places did not respond. Nothing was marked verified.",
    };
  }
}
