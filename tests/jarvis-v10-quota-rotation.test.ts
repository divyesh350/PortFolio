/**
 * @file jarvis-v10-quota-rotation.test.ts
 * @description P0 unit tests verifying proactive TPM/RPM/RPD/TPD model rotation at 85%,
 *              exact Retry-After parsing, deployment-scoped schema breakers, WRITE_SAFE
 *              enforcement, UserFacingError redaction, and Telegram 3,800-char chunking.
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AIMessage, AIMessageChunk } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { RunnableLambda } from "@langchain/core/runnables";
import { z } from "zod";
import {
  calculateCooldownSeconds,
  clearLocalCooldownsForTests,
  clearProviderCooldowns,
  isLocallyCoolingDown,
  isLocallySchemaBreakerActive,
  parseRetryAfterSeconds,
} from "../src/server/jarvis/circuit-breaker";
import { classifyErrorKind } from "../src/server/jarvis/usage-log";
import { executeLlmStream } from "../src/server/jarvis/llm-router";
import {
  createRoutedChatModel,
  NoWriteSafeModelError,
  PROFILE_DEFAULT_MAX_TOKENS,
  type RoutedInvocationMeta,
} from "../src/server/jarvis/router/model-factory";
import {
  clearLocalQuotaCountersForTests,
  evaluateCandidateQuota,
  getRpdQuotaKey,
  getRpmQuotaKey,
  getTpdQuotaKey,
  getTpmQuotaKey,
  readCandidateUsage,
} from "../src/server/jarvis/router/quota-rotator";
import { normalizeStructuredSchemaForProvider } from "../src/server/jarvis/router/tool-schema-normalizer";
import {
  chunkTelegramMessage,
  MAX_TELEGRAM_CHARS,
} from "../src/server/jarvis/telegram-service";
import { toUserFacingError } from "../src/server/jarvis/user-facing-error";

describe("JARVIS v10 P0 — Token-Aware Model Rotation & Safe Errors", () => {
  afterEach(() => {
    clearLocalCooldownsForTests();
    clearLocalQuotaCountersForTests();
  });

  it("parses exact Retry-After durations from Groq messages and HTTP headers", () => {
    const groqMsg = new Error(
      "429 Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 5730, Requested 3100. Please try again in 30.99s.",
    );
    assert.equal(parseRetryAfterSeconds(groqMsg), 31);
    assert.equal(calculateCooldownSeconds("groq", 429, groqMsg), 31);

    const headerErr = {
      status: 429,
      headers: new Map([["Retry-After", "18"]]),
      message: "Too many requests",
    };
    assert.equal(parseRetryAfterSeconds(headerErr), 18);
    assert.equal(calculateCooldownSeconds("gemini", 429, headerErr), 18);

    const msErr = new Error("Rate limit exceeded. Try again in 500ms.");
    assert.equal(parseRetryAfterSeconds(msErr), 1);
  });

  it("proactively rotates past candidates reaching >= 85% TPM, RPD, or TPD headroom before calling them", async () => {
    const now = new Date();
    const geminiTpmKey = getTpmQuotaKey("gemini", "gemini-4-hydrogen", now);
    const groq120TpmKey = getTpmQuotaKey("groq", "openai/gpt-oss-120b", now);

    // Put Gemini at 220k/250k TPM (88%) -> should rotate directly to Groq 120B before calling Gemini
    const quotaMap: Record<string, number> = {
      [geminiTpmKey]: 220_000,
      [groq120TpmKey]: 100,
    };

    const calledModels: string[] = [];
    const metas: RoutedInvocationMeta[] = [];

    const routed = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      estimatedInputTokens: 2000,
      quotaMap,
      resolvedKeys: {
        gemini: "AIzaFakeGemini",
        groq: "gsk_FakeGroq",
        mistral: "mistral_fake",
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      isSchemaBreakerActiveFn: async () => false,
      onMeta: (m) => metas.push(m),
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async () => {
          calledModels.push(`${spec.provider}:${spec.model}`);
          return new AIMessage("Handled safely via Groq 120B.");
        }) as unknown as BaseChatModel,
    });

    assert.equal(routed.primaryCandidate.provider, "groq");
    assert.equal(routed.primaryCandidate.model, "openai/gpt-oss-120b");
    await routed.model.invoke("Set loan principal as 66000");
    assert.deepEqual(calledModels, ["groq:openai/gpt-oss-120b"]);
    assert.equal(metas[0]?.rotationReason, "tpm_headroom");
  });

  it("evaluates RPD and TPD caps at 85% cleanly", () => {
    const now = new Date();
    const rpdKey = getRpdQuotaKey("groq", "openai/gpt-oss-20b", now);
    const evalRpd = evaluateCandidateQuota(
      "groq",
      "openai/gpt-oss-20b",
      500,
      { [rpdKey]: 850 },
      now,
    );
    assert.equal(evalRpd.allowed, false);
    assert.equal(evalRpd.blockReason, "rpd_cap");

    const tpdKey = getTpdQuotaKey("groq", "openai/gpt-oss-120b", now);
    const evalTpd = evaluateCandidateQuota(
      "groq",
      "openai/gpt-oss-120b",
      2000,
      { [tpdKey]: 169_000 },
      now,
    );
    assert.equal(evalTpd.allowed, false);
    assert.equal(evalTpd.blockReason, "tpd_cap");
  });

  it("trips deployment-scoped schema_invalid breaker on 400 and skips broken candidate on next turn", async () => {
    const calls: string[] = [];
    const breakerArgs: Array<{
      provider: string;
      model: string;
      hash: string;
    }> = [];

    const routed1 = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFakeGemini",
        groq: "gsk_FakeGroq",
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      setSchemaBreakerFn: async (provider, model, hash) => {
        breakerArgs.push({ provider, model, hash });
      },
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async () => {
          calls.push(spec.model);
          if (spec.provider === "gemini") {
            const err = new Error(
              "400 Bad Request: function_declarations[0].parameters: Proto field is not repeating, cannot start list",
            ) as Error & { status: number };
            err.status = 400;
            throw err;
          }
          return new AIMessage("Groq succeeded after Gemini schema 400");
        }) as unknown as BaseChatModel,
    });

    const res = await routed1.model.invoke("test");
    assert.equal(
      String((res as AIMessage).content),
      "Groq succeeded after Gemini schema 400",
    );
    assert.equal(breakerArgs.length, 1);
    assert.equal(breakerArgs[0]?.provider, "gemini");
    assert.equal(
      isLocallySchemaBreakerActive(
        "gemini",
        "gemini-4-hydrogen",
        breakerArgs[0]!.hash,
      ),
      false,
    );

    // Now test real setSchemaBreaker tripping local isolation when default breaker is used
    const routed2 = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFakeGemini",
        groq: "gsk_FakeGroq",
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async () => {
          if (spec.provider === "gemini") {
            throw new Error(
              "400 Bad Request: Proto field is not repeating, cannot start list",
            );
          }
          return new AIMessage("Fallback ok");
        }) as unknown as BaseChatModel,
    });
    await routed2.model.invoke("test2");

    // Third turn should skip Gemini proactively via active schema breaker
    const routed3 = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFakeGemini",
        groq: "gsk_FakeGroq",
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(
          async () => new AIMessage(spec.model),
        ) as unknown as BaseChatModel,
    });
    assert.equal(routed3.primaryCandidate.provider, "groq");
  });

  it("never drops WRITE_SAFE enforcement when primary models rotate", async () => {
    await assert.rejects(
      () =>
        createRoutedChatModel("brain", {
          requireWriteSafe: true,
          resolvedKeys: {
            gemini: null,
            groq: null,
            mistral: null,
            openrouter: "sk-or-v1-fake",
          },
        }),
      NoWriteSafeModelError,
    );
  });

  it("maps raw provider errors via toUserFacingError without leaking URLs, HTML, or stack traces", () => {
    const raw = new Error(
      "OpsAgent error: [GoogleGenerativeAI Error]: Error fetching from https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen: [400 Bad Request] Proto field is not repeating &quot;foo&quot;",
    );
    const mapped = toUserFacingError({
      err: raw,
      mutated: false,
      refId: "ABC12345",
      retryPrompt: "Set loan principal as 66000",
      channel: "web",
    });

    assert.equal(mapped.errorKind, "schema_invalid");
    assert.ok(mapped.text.includes("Nothing was changed."));
    assert.ok(mapped.text.includes("Ref: ABC12345."));
    assert.equal(mapped.text.includes("https://"), false);
    assert.equal(mapped.text.includes("generativelanguage"), false);
    assert.equal(mapped.text.includes("&quot;"), false);
    assert.equal(mapped.retryChip?.kind, "retry_turn");
    assert.equal(mapped.retryChip?.retryPrompt, "Set loan principal as 66000");
  });

  it("chunks long Telegram messages cleanly at <= 3,800 chars with balanced HTML tags", () => {
    const longHtml = `<b>Daily Plan</b>\n${Array.from({ length: 180 }, (_, i) => `• <i>Task ${i + 1}</i>: Verify portfolio build and review PR comments in detail`).join("\n")}`;
    assert.ok(longHtml.length > 4096);

    const chunks = chunkTelegramMessage(longHtml, MAX_TELEGRAM_CHARS, true);
    assert.ok(chunks.length >= 2);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= MAX_TELEGRAM_CHARS);
      const opens = (chunk.match(/<i>/g) ?? []).length;
      const closes = (chunk.match(/<\/i>/g) ?? []).length;
      assert.equal(opens, closes, "Each HTML chunk must balance <i> tags");
    }
  });

  it("recovers read-only ops turns via gemini-2.5-flash when preview gemini-4-hydrogen returns HTTP 503", async () => {
    assert.equal(PROFILE_DEFAULT_MAX_TOKENS.ops, 320);

    const attemptedModels: string[] = [];
    const routed = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: false,
      resolvedKeys: {
        gemini: "AIzaFakeGemini",
        groq: null,
        mistral: null,
        openrouter: null,
      },
      setCooldownFn: async () => {},
      buildCandidateModelFn: (spec) => {
        attemptedModels.push(spec.model);
        return RunnableLambda.from(async () => {
          if (spec.model === "gemini-4-hydrogen") {
            const err = new Error(
              "503 Service Unavailable: high demand",
            ) as Error & { status?: number };
            err.status = 503;
            throw err;
          }
          return new AIMessage(`Recovered via ${spec.model}`);
        }) as unknown as BaseChatModel;
      },
    });

    const reply = await routed.model.invoke("What is the plan for a day?");
    assert.match(String(reply.content), /gemini-2\.5-flash/);
    assert.deepEqual(attemptedModels.slice(0, 2), [
      "gemini-4-hydrogen",
      "gemini-2.5-flash",
    ]);
  });

  it("load-balances across idle providers when primary has recent rpm/rpd and saves tokens on read-only ops", async () => {
    const now = new Date();
    const metas: RoutedInvocationMeta[] = [];

    // 1) Write-safe ops turn where Gemini 4 already handled a recent request -> load-balances to Groq/Mistral
    const balanced = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFake",
        groq: "gsk_fake",
        mistral: "mistral_fake",
        openrouter: null,
      },
      quotaMap: {
        [getRpmQuotaKey("gemini", "gemini-4-hydrogen", now)]: 2,
        [getRpdQuotaKey("gemini", "gemini-4-hydrogen", now)]: 10,
      },
      isCoolingDownFn: async () => false,
      onMeta: (m) => metas.push(m),
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(
          async () =>
            new AIMessage({
              content: `Handled by ${spec.provider}:${spec.model}`,
            }),
        ) as unknown as BaseChatModel,
    });

    assert.notEqual(balanced.primaryCandidate.provider, "gemini");
    assert.ok(
      balanced.primaryCandidate.provider === "groq" ||
        balanced.primaryCandidate.provider === "mistral",
    );
    await balanced.model.invoke("Create task Review Q4 goals");
    assert.equal(metas[0]?.rotationReason, "load_balance");

    // 2) Read-only ops turn with empty quotaMap -> promotes lightweight token-saving model
    const readMetas: RoutedInvocationMeta[] = [];
    const readSaved = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: false,
      resolvedKeys: {
        gemini: "AIzaFake",
        groq: "gsk_fake",
        mistral: "mistral_fake",
        openrouter: "or_fake",
      },
      quotaMap: {},
      isCoolingDownFn: async () => false,
      onMeta: (m) => readMetas.push(m),
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(
          async () =>
            new AIMessage({
              content: `Read via ${spec.model}`,
            }),
        ) as unknown as BaseChatModel,
    });

    assert.notEqual(readSaved.primaryCandidate.model, "gemini-4-hydrogen");
    await readSaved.model.invoke("What is my plan for today?");
    assert.equal(readMetas[0]?.rotationReason, "token_save");
  });

  it("recovers mid-stream after empty keepalive chunks or empty stream completion by falling back to Mistral", async () => {
    const cooldownCalls: Array<{ provider: string; model: string }> = [];
    const streamedTexts: string[] = [];

    const routed = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFake",
        groq: "gsk_fake",
        mistral: "mistral_fake",
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      setCooldownFn: async (provider, model) => {
        cooldownCalls.push({ provider, model });
      },
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async function* () {
          if (spec.provider === "gemini") {
            // Candidate 1 yields empty role/thinking chunks and then throws mid-stream
            yield new AIMessageChunk({ content: "" });
            yield new AIMessageChunk({ content: "   " });
            throw Object.assign(new Error("Upstream stream reset"), {
              status: 503,
            });
          }
          if (spec.provider === "groq") {
            // Candidate 2 completes silently with empty content and zero tool calls
            yield new AIMessageChunk({ content: "" });
            return;
          }
          // Candidate 3 (Mistral) delivers actual response
          yield new AIMessageChunk({ content: "Morning agenda: " });
          yield new AIMessageChunk({ content: "Standup at 10am." });
        }) as unknown as BaseChatModel,
    });

    for await (const chunk of await routed.model.stream("Plan for today?")) {
      streamedTexts.push(String(chunk.content ?? ""));
    }

    assert.equal(
      streamedTexts.join("").trim(),
      "Morning agenda: Standup at 10am.",
    );
    assert.ok(
      cooldownCalls.some(
        (c) => c.provider === "gemini" && c.model === "gemini-4-hydrogen",
      ),
    );
    assert.ok(
      cooldownCalls.some(
        (c) => c.provider === "groq" && c.model === "openai/gpt-oss-120b",
      ),
    );
  });

  it("manual executeLlmStream fails over on empty stream output and tracks usage/rotation", async () => {
    const seenProviders: string[] = [];
    const tokens: string[] = [];

    const result = await executeLlmStream(
      {
        tier: "fast",
        messages: [{ role: "user", content: "Quick status check" }],
        resolvedKeys: {
          groq: "gsk_fake",
          gemini: "AIzaFake",
          mistral: "mistral_fake",
          openrouter: null,
        },
      },
      {
        onToken: (delta) => tokens.push(delta),
        createStream: async (candidate) => {
          seenProviders.push(candidate.provider);
          if (seenProviders.length === 1) {
            async function* emptyStream() {
              yield { choices: [{ delta: { content: "" } }] };
            }
            return emptyStream() as never;
          }
          async function* validStream() {
            yield { choices: [{ delta: { content: "All systems green." } }] };
            yield {
              choices: [],
              usage: {
                prompt_tokens: 20,
                completion_tokens: 5,
                total_tokens: 25,
              },
            };
          }
          return validStream() as never;
        },
      },
    );

    assert.equal(seenProviders.length, 2);
    assert.equal(result.content, "All systems green.");
    assert.equal(tokens.join(""), "All systems green.");
    const recorded = readCandidateUsage(result.provider, result.model);
    assert.ok(recorded.rpd >= 1);
    assert.ok(recorded.tpm >= 25);
  });

  it("builds OpenAI-compatible structured output runnables with normalized non-strict schemas", async () => {
    const schemaWithOptionals = z.object({
      intent: z.enum(["single", "chit_chat"]),
      directReply: z.string().optional(),
      notes: z.array(z.string()).optional(),
    });

    for (const provider of ["groq", "mistral", "openrouter"] as const) {
      const normalized = normalizeStructuredSchemaForProvider(
        schemaWithOptionals,
        provider,
      );
      assert.equal(normalized.type, "object");
      const req = Array.isArray(normalized.required) ? normalized.required : [];
      assert.ok(req.includes("intent"));
      assert.equal(req.includes("directReply"), false);
    }

    const routed = await createRoutedChatModel("planner", {
      resolvedKeys: {
        groq: "gsk_fake_test_key",
        gemini: null,
        mistral: null,
        openrouter: null,
      },
      structuredSchema: schemaWithOptionals,
    });
    assert.equal(routed.primaryCandidate.provider, "groq");
  });

  it("times out stalled streams to fallback candidate and avoids splicing once real prose started", async () => {
    const tokens: string[] = [];
    const routedTimeout = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      timeoutMs: 40,
      resolvedKeys: {
        gemini: "AIzaFake",
        groq: "gsk_fake",
        mistral: "mistral_fake",
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      setCooldownFn: async () => {},
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async function* () {
          if (spec.provider === "gemini") {
            yield new AIMessageChunk({ content: "" });
            await new Promise((r) => setTimeout(r, 150));
            yield new AIMessageChunk({ content: "too late" });
            return;
          }
          yield new AIMessageChunk({ content: "Groq fast recovery." });
        }) as unknown as BaseChatModel,
    });

    for await (const chunk of await routedTimeout.model.stream("Hello")) {
      tokens.push(String(chunk.content ?? ""));
    }
    assert.equal(tokens.join("").trim(), "Groq fast recovery.");

    const splicedAttempts: string[] = [];
    const routedNoSplice = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFake",
        groq: "gsk_fake",
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      setCooldownFn: async () => {},
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async function* () {
          splicedAttempts.push(spec.provider);
          if (spec.provider === "gemini") {
            yield new AIMessageChunk({ content: "Started prose " });
            throw new Error("Connection reset mid-sentence");
          }
          yield new AIMessageChunk({ content: "Should not splice" });
        }) as unknown as BaseChatModel,
    });

    await assert.rejects(async () => {
      for await (const _chunk of await routedNoSplice.model.stream("Hello")) {
        // consume
      }
    }, /Connection reset mid-sentence/);
    assert.deepEqual(splicedAttempts, ["gemini"]);
  });

  it("classifies Mistral 402 subscription errors as auth, cools down for 1h, and clears on key reset", async () => {
    const err402 = Object.assign(
      new Error("402 You need a subscription to access this API."),
      { status: 402 },
    );
    assert.equal(classifyErrorKind(err402, 402), "auth");
    assert.equal(calculateCooldownSeconds("mistral", 402, err402), 3600);

    const calls: string[] = [];
    const routed1 = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: null,
        groq: null,
        mistral: "mistral_unsubscribed_key",
        openrouter: null,
      },
      isCoolingDownFn: async (p, m) => isLocallyCoolingDown(p, m),
      buildCandidateModelFn: (spec) =>
        RunnableLambda.from(async () => {
          calls.push(spec.provider);
          throw err402;
        }) as unknown as BaseChatModel,
    });

    await assert.rejects(() => routed1.model.invoke("Create task Test"));
    assert.deepEqual(calls, ["mistral"]);
    assert.equal(isLocallyCoolingDown("mistral", "mistral-small-2603"), true);

    await clearProviderCooldowns("mistral");
    assert.equal(isLocallyCoolingDown("mistral", "mistral-small-2603"), false);
  });

  it("applies 30s cooldown (not 24h schema blackout) on Groq runtime Tool call validation failed", async () => {
    const cooldownCalls: Array<{
      provider: string;
      model: string;
      secs: number;
    }> = [];
    const breakerCalls: string[] = [];

    const groqOnly = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: null,
        groq: "gsk_fake",
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      setCooldownFn: async (provider, model, secs) => {
        cooldownCalls.push({ provider, model, secs });
      },
      setSchemaBreakerFn: async (provider, model) => {
        breakerCalls.push(`${provider}:${model}`);
      },
      buildCandidateModelFn: () =>
        RunnableLambda.from(async () => {
          throw Object.assign(
            new Error(
              "Tool call validation failed: parameters for tool listCalendarEvents did not match schema",
            ),
            { status: 500 },
          );
        }) as unknown as BaseChatModel,
    });

    await assert.rejects(() => groqOnly.model.invoke("Plan my day"));
    assert.equal(breakerCalls.length, 0);
    assert.deepEqual(cooldownCalls, [
      { provider: "groq", model: "openai/gpt-oss-120b", secs: 30 },
    ]);
  });

  it("recovers structured output via jsonMode fallback when response_format 400 occurs and strips optional nulls", async () => {
    const planLikeSchema = z.object({
      intent: z.enum(["single", "chit_chat"]),
      label: z.string().optional(),
    });
    const calls: string[] = [];

    const routed = await createRoutedChatModel("planner", {
      agentName: "planner",
      structuredSchema: planLikeSchema,
      resolvedKeys: {
        groq: "gsk_fake",
        gemini: null,
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      buildCandidateModelFn: () =>
        ({
          withStructuredOutput: (_schema: unknown, cfg?: { method?: string }) =>
            RunnableLambda.from(async () => {
              const mode = cfg?.method ?? "jsonSchema";
              calls.push(mode);
              if (mode !== "jsonMode") {
                throw Object.assign(
                  new Error(
                    "400 invalid JSON schema for response_format: 'extract'",
                  ),
                  { status: 400 },
                );
              }
              return {
                raw: new AIMessage({
                  content: '{"intent":"single","label":null}',
                }),
                parsed: { intent: "single", label: null },
              };
            }),
        }) as unknown as BaseChatModel,
    });

    const out = await routed.model.invoke("Plan today");
    assert.deepEqual(calls, ["jsonSchema", "jsonMode"]);
    assert.equal(out.intent, "single");
    assert.equal(out.label, undefined);
  });
});
