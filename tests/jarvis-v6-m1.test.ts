import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { resolveJobProofBytes } from "../src/app/api/admin/jobs/[id]/proof/route";
import { prepareJobProofPersistence } from "../src/app/api/jarvis/jobs/runner/[id]/report/route";
import {
  AI_PROVIDERS,
  INTEGRATION_SECRET_KINDS,
} from "../src/server/jarvis/provider-secret-service";
import { cleanupOrphanedBrainB2Object } from "../src/server/jarvis/rag/brain-ingest-service";
import {
  prepareResumeStoragePayload,
  resolveResumeBinaryBytes,
} from "../src/server/jarvis/resume/resume-service";
import {
  buildB2PutObjectInput,
  buildBrainDocB2Key,
  buildJobProofB2Key,
  buildResumeB2Key,
  buildTrainingSnapshotB2Keys,
  deleteB2Object,
  getB2ObjectBytes,
  getB2ObjectText,
  sanitizeB2FileName,
  testB2Connection,
  TRAINING_LATEST_B2_KEYS,
  uploadB2Object,
} from "../src/server/jarvis/storage/b2-client";
import {
  B2_SECRET_KINDS,
  clearB2Credentials,
  getB2SettingsStatus,
  resolveB2Config,
  saveB2Credentials,
} from "../src/server/jarvis/storage/b2-secret-service";

const TEST_AUTH_SECRET = "jarvis-v6-test-secret-minimum-32-characters";

describe("JARVIS v6 Milestone 1 — Backblaze B2 Storage & Zero-Downtime Binary Offload", () => {
  it("generates deterministic, traversal-safe B2 keys across all prefixes", () => {
    assert.equal(
      buildResumeB2Key(3),
      "resumes/v3/Divyesh-Bakaraniya-Resume.pdf",
    );
    assert.equal(
      sanitizeB2FileName("../../etc/passwd?token=1"),
      "passwd-token-1",
    );
    assert.equal(
      buildBrainDocB2Key("grp_123", "../Architecture Notes (Final).pdf"),
      "brain-docs/grp_123/Architecture-Notes-Final-.pdf",
    );
    assert.equal(
      buildJobProofB2Key("job_abc"),
      "job-proofs/job_abc/confirmation.jpg",
    );
    assert.deepEqual(buildTrainingSnapshotB2Keys(5), {
      dossier: "training/snapshots/v5/jarvis-master-dossier.md",
      sft: "training/snapshots/v5/jarvis-sft-dataset.jsonl",
      dpo: "training/snapshots/v5/jarvis-dpo-pairs.jsonl",
    });
    assert.equal(
      TRAINING_LATEST_B2_KEYS.dossier,
      "training/latest/jarvis-master-dossier.md",
    );
  });

  it("enforces zero per-object ACL headers on PutObjectCommand", async () => {
    const rawInput = buildB2PutObjectInput({
      bucket: "private-vault",
      key: "/resumes/v1/Divyesh-Bakaraniya-Resume.pdf",
      body: Buffer.from("%PDF-1.7"),
      contentType: "application/pdf",
    });
    assert.equal("ACL" in rawInput, false);
    assert.equal(rawInput.Key, "resumes/v1/Divyesh-Bakaraniya-Resume.pdf");

    const sentCommands: unknown[] = [];
    const mockClient = {
      send: async (cmd: unknown) => {
        sentCommands.push(cmd);
        return { ETag: '"etag-123"' };
      },
    };

    const res = await uploadB2Object(
      {
        key: "resumes/v1/Divyesh-Bakaraniya-Resume.pdf",
        body: Buffer.from("%PDF-1.7"),
        contentType: "application/pdf",
      },
      {
        configOverride: {
          endpoint: "https://s3.us-west-004.backblazeb2.com",
          region: "us-west-004",
          bucket: "private-vault",
          keyId: "key_id_123",
          appKey: "app_key_456",
        },
        clientOverride: mockClient,
      },
    );

    assert.equal(res.etag, '"etag-123"');
    assert.equal(sentCommands.length, 1);
    const putCmd = sentCommands[0] as PutObjectCommand;
    assert.ok(putCmd instanceof PutObjectCommand);
    assert.equal("ACL" in putCmd.input, false);
  });

  it("keeps B2 secrets isolated from CachedProviderKeys and resolves DB over .env cleanly", async () => {
    for (const kind of B2_SECRET_KINDS) {
      assert.equal((AI_PROVIDERS as readonly string[]).includes(kind), false);
      assert.equal(
        (INTEGRATION_SECRET_KINDS as readonly string[]).includes(kind),
        false,
      );
    }

    const origSecret = process.env.AUTH_SECRET;
    const origEndpoint = process.env.B2_ENDPOINT;
    process.env.AUTH_SECRET = TEST_AUTH_SECRET;
    process.env.B2_ENDPOINT = "https://s3.env-fallback.backblazeb2.com";

    const store = new Map<
      string,
      {
        provider: string;
        ciphertext: string;
        iv: string;
        authTag: string;
        lastFour: string;
        updatedAt: Date;
      }
    >();

    const mockPrisma = {
      providerSecret: {
        findMany: async () => Array.from(store.values()),
        upsert: async ({
          where,
          create,
        }: {
          where: { provider: string };
          update: unknown;
          create: unknown;
        }) => {
          const payload = create as {
            provider: string;
            ciphertext: string;
            iv: string;
            authTag: string;
            lastFour: string;
          };
          const row = {
            ...payload,
            provider: where.provider,
            updatedAt: new Date(),
          };
          store.set(where.provider, row);
          return row;
        },
        deleteMany: async ({
          where,
        }: {
          where: { provider: { in: string[] } };
        }) => {
          for (const key of where.provider.in) {
            store.delete(key);
          }
          return { count: where.provider.in.length };
        },
      },
    };

    try {
      const savedStatus = await saveB2Credentials(
        {
          b2_endpoint: "https://s3.us-west-004.backblazeb2.com/",
          b2_region: "us-west-004",
          b2_bucket: "jarvis-private",
          b2_key_id: "004keyid1234",
          b2_app_key: "K004supersecret9876",
        },
        mockPrisma,
      );

      assert.equal(savedStatus.configured, true);
      assert.equal(savedStatus.fields.b2_app_key.displayValue, null);
      assert.equal(savedStatus.fields.b2_app_key.lastFour, "9876");
      assert.equal(savedStatus.fields.b2_key_id.displayValue, null);
      assert.equal(
        savedStatus.fields.b2_endpoint.displayValue,
        "https://s3.us-west-004.backblazeb2.com",
      );

      const resolved = await resolveB2Config(mockPrisma);
      assert.deepEqual(resolved, {
        endpoint: "https://s3.us-west-004.backblazeb2.com",
        region: "us-west-004",
        bucket: "jarvis-private",
        keyId: "004keyid1234",
        appKey: "K004supersecret9876",
      });

      const cleared = await clearB2Credentials(undefined, mockPrisma);
      assert.equal(cleared.configured, false);
      const afterClear = await getB2SettingsStatus(mockPrisma);
      assert.equal(afterClear.fields.b2_endpoint.source, "environment");
    } finally {
      if (origSecret !== undefined) process.env.AUTH_SECRET = origSecret;
      else delete process.env.AUTH_SECRET;
      if (origEndpoint !== undefined) process.env.B2_ENDPOINT = origEndpoint;
      else delete process.env.B2_ENDPOINT;
    }
  });

  it("supports HeadBucket test, stream reads, and best-effort delete", async () => {
    const config = {
      endpoint: "https://s3.us-west-004.backblazeb2.com",
      region: "us-west-004",
      bucket: "jarvis-private",
      keyId: "kid",
      appKey: "akey",
    };

    const okTest = await testB2Connection({
      configOverride: config,
      clientOverride: { send: async () => ({}) },
    });
    assert.equal(okTest.ok, true);
    assert.equal(okTest.bucket, "jarvis-private");

    const bytes = await getB2ObjectBytes("resumes/v1/test.pdf", {
      configOverride: config,
      clientOverride: {
        send: async () => ({
          Body: {
            transformToByteArray: async () => new Uint8Array([1, 2, 3]),
          },
        }),
      },
    });
    assert.deepEqual(Array.from(bytes), [1, 2, 3]);

    const text = await getB2ObjectText(
      "training/latest/jarvis-master-dossier.md",
      {
        configOverride: config,
        clientOverride: {
          send: async () => ({
            Body: Buffer.from("# Dossier\nReady", "utf8"),
          }),
        },
      },
    );
    assert.equal(text, "# Dossier\nReady");

    const delFailSafe = await deleteB2Object("missing/key", {
      configOverride: config,
      clientOverride: {
        send: async () => {
          throw new Error("NoSuchKey");
        },
      },
    });
    assert.equal(delFailSafe.deleted, false);
  });

  it("handles dual-read Resume & Proof fallback cleanly (B2-first vs Neon legacy)", async () => {
    const b2Config = {
      endpoint: "https://s3.us-west-004.backblazeb2.com",
      region: "us-west-004",
      bucket: "jarvis-private",
      keyId: "kid",
      appKey: "akey",
    };

    // Resume upload with B2 configured sets fileBytes: null
    const uploadedResume = await prepareResumeStoragePayload(
      { version: 4, buffer: Buffer.from("%PDF-1.7-test") },
      {
        configOverride: b2Config,
        clientOverride: { send: async () => ({ ETag: '"ok"' }) },
      },
    );
    assert.equal(
      uploadedResume.b2ObjectKey,
      "resumes/v4/Divyesh-Bakaraniya-Resume.pdf",
    );
    assert.equal(uploadedResume.fileBytes, null);

    // Resume upload without B2 falls back to Neon fileBytes
    const neonResume = await prepareResumeStoragePayload(
      { version: 4, buffer: Buffer.from("%PDF-1.7-test") },
      { configOverride: null },
    );
    assert.equal(neonResume.b2ObjectKey, null);
    assert.ok(neonResume.fileBytes && neonResume.fileBytes.byteLength > 0);

    // Dual-read: prefers B2, falls back to fileBytes on error
    const fromB2 = await resolveResumeBinaryBytes(
      {
        b2ObjectKey: "resumes/v4/Divyesh-Bakaraniya-Resume.pdf",
        fileBytes: null,
      },
      {
        configOverride: b2Config,
        clientOverride: {
          send: async () => ({ Body: Buffer.from("%PDF-from-b2") }),
        },
      },
    );
    assert.equal(fromB2?.toString("utf8"), "%PDF-from-b2");

    const fromFallback = await resolveResumeBinaryBytes(
      {
        b2ObjectKey: "resumes/v4/Divyesh-Bakaraniya-Resume.pdf",
        fileBytes: Buffer.from("%PDF-legacy-neon"),
      },
      {
        configOverride: b2Config,
        clientOverride: {
          send: async () => {
            throw new Error("B2 unreachable");
          },
        },
      },
    );
    assert.equal(fromFallback?.toString("utf8"), "%PDF-legacy-neon");

    // Job proof upload & dual-read fallback
    const b2Proof = await prepareJobProofPersistence(
      "job_99",
      Buffer.from("jpeg-bytes").toString("base64"),
      {
        configOverride: b2Config,
        clientOverride: { send: async () => ({ ETag: '"img"' }) },
      },
    );
    assert.equal(b2Proof?.proofB2Key, "job-proofs/job_99/confirmation.jpg");
    assert.equal(b2Proof?.proofScreenshotBase64, null);

    const legacyProof = await resolveJobProofBytes(
      {
        proofB2Key: null,
        proofScreenshotBase64: Buffer.from("legacy-jpeg").toString("base64"),
      },
      { configOverride: null },
    );
    assert.equal(legacyProof?.toString("utf8"), "legacy-jpeg");
  });

  it("cleans up Brain B2 object only when no active chunks reference it", async () => {
    const deletedKeys: string[] = [];
    const mockClient = {
      send: async (cmd: unknown) => {
        const c = cmd as { input?: { Key?: string } };
        if (c.input?.Key) deletedKeys.push(c.input.Key);
        return {};
      },
    };
    const b2Deps = {
      configOverride: {
        endpoint: "https://s3.us-west-004.backblazeb2.com",
        region: "us-west-004",
        bucket: "jarvis-private",
        keyId: "kid",
        appKey: "akey",
      },
      clientOverride: mockClient,
    };

    const stillReferenced = await cleanupOrphanedBrainB2Object(
      "brain-docs/g1/spec.pdf",
      {
        countActiveRefsFn: async () => 2,
        b2Deps,
      },
    );
    assert.equal(stillReferenced.deleted, false);
    assert.equal(deletedKeys.length, 0);

    const orphaned = await cleanupOrphanedBrainB2Object(
      "brain-docs/g1/spec.pdf",
      {
        countActiveRefsFn: async () => 0,
        b2Deps,
      },
    );
    assert.equal(orphaned.deleted, true);
    assert.deepEqual(deletedKeys, ["brain-docs/g1/spec.pdf"]);
  });
});
