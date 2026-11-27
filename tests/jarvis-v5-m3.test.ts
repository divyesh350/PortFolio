import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeCanonicalUrlHash,
  detectAtsPlatform,
  isBannedAggregatorHostname,
  validateCareerPageUrl,
} from "../src/server/jarvis/jobs/domain-policy";
import {
  extractCandidateUrlsFromSearch,
  runCareerPageJobScout,
} from "../src/server/jarvis/jobs/job-scout";
import { constantTimeBearerMatch } from "../src/server/jarvis/jobs/runner-token-service";
import { generateJobPrepKit } from "../src/server/jarvis/jobs/prep-kit-service";

describe("JARVIS v5 Milestone 3 — Career-Page Job Scout, Local Runner & Prep Kit", () => {
  it("blocks LinkedIn, Naukri, Apna, Indeed, Glassdoor & Internshala while allowing direct career/ATS URLs", () => {
    const blocked = [
      "https://www.linkedin.com/jobs/view/123456",
      "https://in.indeed.com/viewjob?jk=abc",
      "https://www.naukri.com/job-listings-ai-engineer",
      "https://apna.co/jobs/full-stack-bengaluru",
      "https://www.glassdoor.co.in/job-listing/staff-ai",
      "https://glassdoor.com/Job/test",
      "https://internshala.com/job/detail/test",
    ];
    for (const url of blocked) {
      const res = validateCareerPageUrl(url);
      assert.equal(res.allowed, false, `Expected blocked URL: ${url}`);
    }

    assert.equal(isBannedAggregatorHostname("jobs.linkedin.com"), true);

    const allowedGh = validateCareerPageUrl(
      "https://boards.greenhouse.io/anthropic/jobs/441234?utm_source=x&gh_src=y",
    );
    assert.equal(allowedGh.allowed, true);
    assert.equal(allowedGh.atsPlatform, "greenhouse");
    // Tracking params stripped deterministically for deduplication
    assert.equal(
      allowedGh.canonicalUrl,
      "https://boards.greenhouse.io/anthropic/jobs/441234",
    );
    assert.equal(
      allowedGh.urlHash,
      computeCanonicalUrlHash(allowedGh.canonicalUrl),
    );

    assert.equal(detectAtsPlatform("jobs.lever.co"), "lever");
    assert.equal(detectAtsPlatform("jobs.ashbyhq.com"), "ashby");
    assert.equal(detectAtsPlatform("acme.wd5.myworkdayjobs.com"), "workday");
    assert.equal(detectAtsPlatform("careers.linear.app"), "direct");
  });

  it("extracts candidate URLs, rejects aggregators, dedupes urlHash, and queues high-fit matches", async () => {
    const urls = extractCandidateUrlsFromSearch(`
      1. [LinkedIn Role](https://www.linkedin.com/jobs/view/99999)
      2. [Stripe Ashby](https://jobs.ashbyhq.com/stripe/ai-engineer-1)
      3. [Existing Lever](https://jobs.lever.co/openai/old-role?utm_medium=social)
      4. [Indeed India](https://in.indeed.com/viewjob?jk=123)
    `);
    assert.equal(urls.length, 4);

    const existingHash = computeCanonicalUrlHash(
      "https://jobs.lever.co/openai/old-role",
    );
    const createdJobs: Array<{
      company: string;
      atsPlatform: string;
      matchScore: number;
    }> = [];
    const telegramAlerts: Array<{ text: string; callbackData: string[] }> = [];

    const result = await runCareerPageJobScout({
      forceRun: true,
      skipCronLog: true,
      configOverride: {
        targetRoles: ["AI Engineer"],
        locations: ["Bengaluru", "Remote"],
        minMatchScore: 75,
        dailyMaxQueued: 5,
      },
      resumeSummaryOverride:
        "Divyesh Bakaraniya — Next.js, LangGraph, pgvector, TypeScript engineer.",
      searchFn: async () => `
        https://www.linkedin.com/jobs/view/99999
        https://in.indeed.com/viewjob?jk=123
        https://jobs.lever.co/openai/old-role?utm_medium=social
        https://jobs.ashbyhq.com/linear/staff-ai-engineer
      `,
      scrapeFn: async () =>
        "Linear is hiring a Staff AI Engineer in Remote / Bengaluru working with TypeScript, Next.js, and autonomous agent workflows.",
      scoreFn: async () => ({
        company: "Linear",
        role: "Staff AI Engineer",
        location: "Remote",
        compensationText: "$180k - $220k",
        matchScore: 92,
        jdSummary:
          "Design AI workflows across Linear web product in TypeScript + React.",
        draftAnswers: {
          whyThisCompany: "Built real-time collaborative systems at scale.",
          threeLinePitch: "Next.js + LangGraph operator production builder.",
          relevantExperienceHighlight: "JARVIS v5 multi-agent runtime.",
          workAuthorization: "Authorized in India",
          noticePeriod: "2 weeks",
        },
      }),
      findExistingHashesFn: async () => new Set([existingHash]),
      createJobFn: async (data) => {
        createdJobs.push({
          company: data.company,
          atsPlatform: data.atsPlatform,
          matchScore: data.matchScore,
        });
        return { id: "job-linear-1" };
      },
      sendTelegramFn: async (text, markup) => {
        const callbacks =
          markup?.inline_keyboard.flat().map((b) => b.callback_data) ?? [];
        telegramAlerts.push({ text, callbackData: callbacks });
      },
    });

    assert.equal(result.rejectedPolicyCount, 2); // LinkedIn + Indeed rejected!
    assert.equal(result.skippedDuplicateCount, 1); // old-role deduped!
    assert.equal(result.queuedCount, 1);
    assert.equal(createdJobs[0]?.company, "Linear");
    assert.equal(createdJobs[0]?.atsPlatform, "ashby");
    assert.equal(telegramAlerts.length, 1);
    assert.ok(
      telegramAlerts[0]!.callbackData.includes("job:approve:job-linear-1"),
    );
    assert.ok(
      telegramAlerts[0]!.callbackData.includes("job:skip:job-linear-1"),
    );
  });

  it("verifies runner Bearer tokens using constant-time comparison", () => {
    const valid = "jvr_a1b2c3d4e5f6a1b2c3d4e5f6";
    assert.equal(constantTimeBearerMatch(`Bearer ${valid}`, valid), true);
    assert.equal(
      constantTimeBearerMatch(`Bearer jvr_wrongtokenvalue00000000`, valid),
      false,
    );
    assert.equal(constantTimeBearerMatch(valid, valid), false);
    assert.equal(constantTimeBearerMatch(null, valid), false);
  });

  it("generates & caches Tailor Interview Prep Kit onto JobApplication.prepKitJson", async () => {
    let persistedPrepKit: unknown = null;

    const mockPrisma = {
      jobApplication: {
        findUnique: async () => ({
          id: "job-1",
          company: "Anthropic",
          role: "AI Platform Engineer",
          status: "saved",
          location: "Remote",
          notes: null,
          sourceUrl: "https://boards.greenhouse.io/anthropic/jobs/1",
          jdSummary: "Build agent runtimes with TypeScript and Postgres.",
          prepKitJson: null,
        }),
        update: async ({ data }: { data: { prepKitJson: unknown } }) => {
          persistedPrepKit = data.prepKitJson;
          return data;
        },
      },
      resumeDocument: {
        findFirst: async () => ({
          summaryText:
            "Full-Stack & AI Engineer shipping Next.js, LangGraph, pgvector systems.",
        }),
      },
    };

    const prepKit = await generateJobPrepKit("job-1", {
      apiKey: "fake-gemini-key",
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
                        missingKeywords: ["OpenTelemetry", "Kafka"],
                        resumeTailoringTips: [
                          "Highlight LangGraph streaming latency benchmarks.",
                        ],
                        coldOutreachDm:
                          "Hi team, I built a low-latency multi-agent LangGraph + pgvector workspace and would love to discuss AI Platform Engineering.",
                        threeLinePitch:
                          "1. Shipped LangGraph multi-agent orchestrator.\n2. Tuned sub-second pgvector + Redis hot cache.\n3. Built end-to-end Next.js 16 production apps.",
                        topInterviewQuestions: [
                          {
                            question:
                              "How do you prevent agent loops and unbounded tool costs?",
                            focusArea: "Agent Reliability",
                            talkingPoints:
                              "Max hops, circuit breakers, and cost-tier routing.",
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    });

    assert.equal(prepKit.missingKeywords.length, 2);
    assert.equal(prepKit.topInterviewQuestions.length, 1);
    assert.ok(persistedPrepKit);
  });
});
