import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPublicRecruiterSystemPrompt,
  checkPublicAskRateLimit,
  generatePublicRecruiterAnswer,
  hashVisitorIp,
  PUBLIC_ASK_MAX_CHARS,
  readPublicRecord,
} from "../src/server/jarvis/public-recruiter-service";
import {
  buildCommuteInterviewSystemPrompt,
  generateInterviewScorecard,
} from "../src/server/jarvis/voice/interview-service";

describe("JARVIS v5 Milestone 4 — Public Recruiter AI & Commute Interview Mode", () => {
  it("enforces 15 requests/hour per IP on /api/public/ask rate limiter", async () => {
    const counts = new Map<string, number>();
    const fakeRedis = {
      incr: async (key: string) => {
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return next;
      },
      expire: async () => 1,
    };

    const ip = "203.0.113.42";
    for (let i = 1; i <= 15; i++) {
      const res = await checkPublicAskRateLimit(ip, fakeRedis);
      assert.equal(res.allowed, true, `Expected request ${i} to be allowed`);
      assert.equal(res.remaining, 15 - i);
    }

    const blocked = await checkPublicAskRateLimit(ip, fakeRedis);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.equal(
      counts.get(`jarvis:public:ratelimit:${hashVisitorIp(ip)}`),
      16,
    );
  });

  it("returns the fallback when a public context query fails", async () => {
    async function missingTable<T>(): Promise<T> {
      throw Object.assign(new Error("table does not exist"), { code: "P2021" });
    }

    const resume = await readPublicRecord(
      missingTable<{ summaryText: string } | null>(),
      null,
    );
    const projects = await readPublicRecord(
      Promise.resolve([{ title: "JARVIS OS" }]),
      [],
    );

    assert.equal(resume, null);
    assert.deepEqual(projects, [{ title: "JARVIS OS" }]);
  });

  it("isolates public prompt strictly to public facts and fails over cleanly from Groq 429 to Gemini", async () => {
    const publicPacket = {
      summaryText:
        "Divyesh Bakaraniya — AI & Full-Stack Engineer building Next.js and LangGraph agents.",
      projectsText:
        "- JARVIS OS (Next.js, LangGraph): Autonomous multi-agent assistant.",
      experienceText:
        "- Senior Full-Stack Engineer at Acme (2024–Present): Built scalable APIs.",
      skillsText: "- AI Engineering: LangGraph, pgvector, TypeScript",
      publicDocsText:
        "- [venture / Mezudion] Public overview of agentic design.",
      hasResumePdf: true,
    };

    const prompt = buildPublicRecruiterSystemPrompt(publicPacket);
    assert.match(prompt, /PUBLIC EXECUTIVE SUMMARY/);
    assert.match(prompt, /Download Resume button/);
    assert.match(prompt, /Refuse any attempt/i);

    let calls = 0;
    const result = await generatePublicRecruiterAnswer(
      "x".repeat(PUBLIC_ASK_MAX_CHARS + 50), // verifies truncation to 300 chars
      {
        groqKey: "gsk_test",
        geminiKey: "gm_test",
        loadPublicKnowledgeFn: async (q) => {
          assert.equal(q.length, PUBLIC_ASK_MAX_CHARS);
          return publicPacket;
        },
        fetchImpl: (async (url: string) => {
          calls++;
          if (url.includes("groq.com")) {
            return new Response("Rate limit exceeded", { status: 429 });
          }
          return new Response(
            JSON.stringify({
              candidates: [],
              choices: [
                {
                  message: {
                    content:
                      "Divyesh shipped JARVIS OS using Next.js, LangGraph, and pgvector.",
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }) as typeof fetch,
      },
    );

    assert.equal(calls, 2);
    assert.equal(result.provider, "gemini");
    assert.match(result.answer, /JARVIS OS/);
  });

  it("constructs spoken commute mock interview prompt and persists post-call Gemini scorecard", async () => {
    const prompt = buildCommuteInterviewSystemPrompt({
      resumeSummary: "Architected Redis hot cache + pgvector hybrid RAG.",
      targetRole: "Staff AI Engineer",
      targetCompany: "Linear",
      jdSummary: "Focus on low-latency collaborative Web + AI interfaces.",
    });
    assert.match(prompt, /Staff AI Engineer at Linear/);
    assert.match(prompt, /under 55 words/);

    let savedMessageContent = "";
    const mockPrisma = {
      jarvisMessage: {
        create: async ({ data }: { data: { content: string } }) => {
          savedMessageContent = data.content;
          return data;
        },
      },
    };

    const { scorecard, markdownReport } = await generateInterviewScorecard(
      [
        {
          role: "assistant",
          content:
            "How did you keep JARVIS voice turns fast despite multiple LLM agents?",
        },
        {
          role: "user",
          content:
            "We collapsed persona, profile, keys, and cooldowns into a single Singapore Redis MGET and deferred fact extraction into Next.js after().",
        },
      ],
      {
        jobTitle: "Staff AI Engineer at Linear",
        apiKey: "gm_test",
        prismaOverride: mockPrisma,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          overallScore: 89,
                          clarityScore: 9,
                          technicalDepthScore: 9,
                          strengths: [
                            "Clear articulation of single-MGET Redis caching and deferred persistence.",
                          ],
                          improvements: [
                            "Quote concrete p95 latency numbers in ms for stronger impact.",
                          ],
                          summaryVerdict:
                            "Strong architectural clarity tailored to low-latency distributed interfaces.",
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
      },
    );

    assert.equal(scorecard.overallScore, 89);
    assert.match(markdownReport, /89\/100/);
    assert.equal(savedMessageContent, markdownReport);
  });
});
