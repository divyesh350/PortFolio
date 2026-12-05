/**
 * @file b2-client.ts
 * @description S3-compatible Backblaze B2 storage client for JARVIS v6.
 *              Strictly uses a private bucket with ZERO per-object ACL headers
 *              (Backblaze B2 rejects ACL headers on S3 PutObject requests).
 *
 * @responsibilities
 * - Build deterministic, traversal-safe B2 object keys for resumes, brain docs, job proofs, and training artifacts.
 * - Construct S3Client instances lazily from AES-256-GCM DB secrets or .env fallback.
 * - Provide typed helpers: `isB2Configured`, `testB2Connection`, `uploadB2Object`,
 *   `getB2ObjectBytes`, `getB2ObjectText`, `getB2PresignedDownloadUrl`, `deleteB2Object`.
 *
 * @dependencies
 * - @aws-sdk/client-s3: S3Client, HeadBucketCommand, PutObjectCommand, GetObjectCommand, DeleteObjectCommand
 * - @aws-sdk/s3-request-presigner: getSignedUrl
 * - ./b2-secret-service: B2Config, resolveB2Config
 *
 * @usedBy
 * - src/app/api/admin/settings/b2/route.ts
 * - src/app/api/admin/settings/b2/migrate/route.ts
 * - src/app/api/admin/resume/upload/route.ts
 * - src/app/api/resume/route.ts
 * - src/app/api/jarvis/jobs/runner/[id]/report/route.ts
 * - src/app/api/admin/jobs/[id]/proof/route.ts
 * - src/app/api/admin/brain/ingest/route.ts
 * - src/server/jarvis/rag/training-compiler.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { recordApiUsage } from "../usage-log";
import { type B2Config, resolveB2Config } from "./b2-secret-service";

export const TRAINING_LATEST_B2_KEYS = {
  dossier: "training/latest/jarvis-master-dossier.md",
  sft: "training/latest/jarvis-sft-dataset.jsonl",
  dpo: "training/latest/jarvis-dpo-pairs.jsonl",
} as const;

export interface B2ClientLike {
  send(command: unknown): Promise<unknown>;
}

export interface B2OperationDeps {
  configOverride?: B2Config | null;
  clientOverride?: B2ClientLike;
  resolveConfigFn?: () => Promise<B2Config | null>;
}

function sanitizePathSegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

/**
 * Sanitizes an uploaded filename cleanly without allowing path traversal or blank names.
 */
export function sanitizeB2FileName(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? "";
  const cleaned = base
    .trim()
    .replace(/\.\.+/g, ".")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "document.bin";
  }
  return cleaned.slice(0, 140);
}

export function buildResumeB2Key(version: number): string {
  const safeVersion = Math.max(1, Math.floor(version));
  return `resumes/v${safeVersion}/Divyesh-Bakaraniya-Resume.pdf`;
}

export function buildBrainDocB2Key(
  docGroupId: string,
  fileName: string,
): string {
  return `brain-docs/${sanitizePathSegment(docGroupId, "doc")}/${sanitizeB2FileName(fileName)}`;
}

export function buildJobProofB2Key(jobId: string): string {
  return `job-proofs/${sanitizePathSegment(jobId, "job")}/confirmation.jpg`;
}

export function buildBrowserShotKey(sessionId: string, label: string): string {
  const shot = sanitizePathSegment(label, "frame");
  return `job-proofs/${sanitizePathSegment(sessionId, "session")}/${shot}.jpg`;
}

export function buildTrainingSnapshotB2Keys(version: number): {
  dossier: string;
  sft: string;
  dpo: string;
} {
  const safeVersion = Math.max(1, Math.floor(version));
  return {
    dossier: `training/snapshots/v${safeVersion}/jarvis-master-dossier.md`,
    sft: `training/snapshots/v${safeVersion}/jarvis-sft-dataset.jsonl`,
    dpo: `training/snapshots/v${safeVersion}/jarvis-dpo-pairs.jsonl`,
  };
}

/**
 * Pure PutObject input builder enforcing Backblaze B2's no-per-object-ACL invariant.
 * Never sets `ACL` on PutObjectCommandInput so private buckets never reject uploads.
 */
export function buildB2PutObjectInput(params: {
  bucket: string;
  key: string;
  body: Buffer | Uint8Array | string;
  contentType: string;
}): PutObjectCommandInput {
  const input: PutObjectCommandInput = {
    Bucket: params.bucket,
    Key: params.key.replace(/^\/+/, ""),
    Body:
      typeof params.body === "string"
        ? Buffer.from(params.body, "utf8")
        : params.body,
    ContentType: params.contentType,
  };
  return input;
}

export function createB2S3Client(config: B2Config): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: {
      accessKeyId: config.keyId,
      secretAccessKey: config.appKey,
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

async function resolveConfigAndClient(deps?: B2OperationDeps): Promise<{
  config: B2Config;
  client: B2ClientLike;
} | null> {
  const config =
    deps?.configOverride !== undefined
      ? deps.configOverride
      : deps?.resolveConfigFn
        ? await deps.resolveConfigFn()
        : await resolveB2Config();

  if (!config) return null;
  const client = deps?.clientOverride ?? createB2S3Client(config);
  return { config, client };
}

async function bodyToBuffer(body: unknown): Promise<Buffer> {
  if (!body) {
    throw new Error("Backblaze B2 returned an empty object body.");
  }
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === "string") return Buffer.from(body, "utf8");

  if (
    typeof body === "object" &&
    "transformToByteArray" in body &&
    typeof (body as { transformToByteArray?: unknown }).transformToByteArray ===
      "function"
  ) {
    const arr = await (
      body as { transformToByteArray: () => Promise<Uint8Array> }
    ).transformToByteArray();
    return Buffer.from(arr);
  }

  if (typeof body === "object" && Symbol.asyncIterator in body) {
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<unknown>) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      else if (typeof chunk === "string")
        chunks.push(Buffer.from(chunk, "utf8"));
    }
    return Buffer.concat(chunks);
  }

  throw new Error("Unsupported Backblaze B2 response stream format.");
}

export async function isB2Configured(deps?: B2OperationDeps): Promise<boolean> {
  const config =
    deps?.configOverride !== undefined
      ? deps.configOverride
      : deps?.resolveConfigFn
        ? await deps.resolveConfigFn()
        : await resolveB2Config();
  return Boolean(config);
}

export async function testB2Connection(deps?: B2OperationDeps): Promise<{
  ok: boolean;
  bucket?: string;
  region?: string;
  endpoint?: string;
  latencyMs: number;
  error?: string;
}> {
  const startMs = performance.now();
  const resolved = await resolveConfigAndClient(deps);
  if (!resolved) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startMs),
      error: "Backblaze B2 credentials are incomplete or not configured.",
    };
  }

  try {
    await resolved.client.send(
      new HeadBucketCommand({ Bucket: resolved.config.bucket }),
    );
    return {
      ok: true,
      bucket: resolved.config.bucket,
      region: resolved.config.region,
      endpoint: resolved.config.endpoint,
      latencyMs: Math.round(performance.now() - startMs),
    };
  } catch (err) {
    return {
      ok: false,
      bucket: resolved.config.bucket,
      region: resolved.config.region,
      endpoint: resolved.config.endpoint,
      latencyMs: Math.round(performance.now() - startMs),
      error:
        err instanceof Error
          ? err.message
          : "Backblaze B2 HeadBucket check failed.",
    };
  }
}

export async function uploadB2Object(
  params: {
    key: string;
    body: Buffer | Uint8Array | string;
    contentType: string;
  },
  deps?: B2OperationDeps,
): Promise<{ key: string; etag?: string }> {
  const resolved = await resolveConfigAndClient(deps);
  if (!resolved) {
    throw new Error("Backblaze B2 is not configured.");
  }

  const input = buildB2PutObjectInput({
    bucket: resolved.config.bucket,
    key: params.key,
    body: params.body,
    contentType: params.contentType,
  });

  const startedAt = performance.now();
  try {
    const result = (await resolved.client.send(new PutObjectCommand(input))) as
      { ETag?: string } | undefined;

    recordApiUsage({
      surface: "b2",
      operation: "storage",
      backend: "provider",
      provider: "backblaze",
      model: "s3",
      latencyMs: Math.round(performance.now() - startedAt),
      statusCode: 200,
    });

    return {
      key: input.Key!,
      etag: result?.ETag,
    };
  } catch (err) {
    recordApiUsage({
      surface: "b2",
      operation: "storage",
      backend: "provider",
      provider: "backblaze",
      model: "s3",
      latencyMs: Math.round(performance.now() - startedAt),
      statusCode: 500,
      errorMessage: err instanceof Error ? err.message : "B2 PutObject failed",
    });
    throw err;
  }
}

export async function getB2ObjectBytes(
  key: string,
  deps?: B2OperationDeps,
): Promise<Buffer> {
  const resolved = await resolveConfigAndClient(deps);
  if (!resolved) {
    throw new Error("Backblaze B2 is not configured.");
  }

  const cleanKey = key.replace(/^\/+/, "");
  const startedAt = performance.now();
  try {
    const response = (await resolved.client.send(
      new GetObjectCommand({
        Bucket: resolved.config.bucket,
        Key: cleanKey,
      }),
    )) as { Body?: unknown } | undefined;

    recordApiUsage({
      surface: "b2",
      operation: "storage",
      backend: "provider",
      provider: "backblaze",
      model: "s3",
      latencyMs: Math.round(performance.now() - startedAt),
      statusCode: 200,
    });

    return bodyToBuffer(response?.Body);
  } catch (err) {
    recordApiUsage({
      surface: "b2",
      operation: "storage",
      backend: "provider",
      provider: "backblaze",
      model: "s3",
      latencyMs: Math.round(performance.now() - startedAt),
      statusCode: 500,
      errorMessage: err instanceof Error ? err.message : "B2 GetObject failed",
    });
    throw err;
  }
}

export async function getB2ObjectText(
  key: string,
  deps?: B2OperationDeps,
): Promise<string> {
  const bytes = await getB2ObjectBytes(key, deps);
  return bytes.toString("utf8");
}

export async function getB2PresignedDownloadUrl(
  key: string,
  expiresInSec = 300,
  deps?: B2OperationDeps,
): Promise<string> {
  const resolved = await resolveConfigAndClient(deps);
  if (!resolved) {
    throw new Error("Backblaze B2 is not configured.");
  }
  if (!(resolved.client instanceof S3Client)) {
    throw new Error("Presigned URL generation requires a real S3Client.");
  }

  const cleanKey = key.replace(/^\/+/, "");
  return getSignedUrl(
    resolved.client,
    new GetObjectCommand({
      Bucket: resolved.config.bucket,
      Key: cleanKey,
    }),
    { expiresIn: Math.max(30, Math.min(3600, Math.round(expiresInSec))) },
  );
}

/**
 * Best-effort object deletion from Backblaze B2. Never throws on missing keys.
 */
export async function deleteB2Object(
  key: string,
  deps?: B2OperationDeps,
): Promise<{ deleted: boolean }> {
  const cleanKey = key.trim().replace(/^\/+/, "");
  if (!cleanKey) return { deleted: false };

  const resolved = await resolveConfigAndClient(deps);
  if (!resolved) return { deleted: false };

  try {
    await resolved.client.send(
      new DeleteObjectCommand({
        Bucket: resolved.config.bucket,
        Key: cleanKey,
      }),
    );
    return { deleted: true };
  } catch (err) {
    console.warn(`[B2Client] Best-effort delete failed for ${cleanKey}:`, err);
    return { deleted: false };
  }
}
