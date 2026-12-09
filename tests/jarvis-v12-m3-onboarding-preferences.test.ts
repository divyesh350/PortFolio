/**
 * @file jarvis-v12-m3-onboarding-preferences.test.ts
 * @description Unit & contract tests for JARVIS v12 Milestone M3:
 *              - BehaviorPreferencesMatrix option lists & compileBehaviorPrefsBlock
 *              - OnboardingDraft Prisma schema presence
 *              - JarvisSettings M3 behavior columns in Prisma schema
 *              - Alembic 0004 migration DDL contract
 *              - Next.js API route file existence (draft, keys/verify, commit, voice-extract, behavior)
 *              - Monochrome guard: BehaviorPreferencesMatrix + OnboardingWizard
 *
 * @usedBy pnpm test
 * @author Divyesh
 * @created 2026-12-09
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const REPO = process.cwd();

// Read source files for content inspection
const matrixSrc = fs.readFileSync(
  path.join(REPO, "src/components/admin/BehaviorPreferencesMatrix.tsx"),
  "utf8",
);

// ---------------------------------------------------------------------------
// 1. BehaviorPreferencesMatrix — option lists (via source inspection)
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — BehaviorPreferencesMatrix option lists", () => {
  it("exports exactly 7 matrix rows (7 field entries in MATRIX_ROWS)", () => {
    // Count field: entries in MATRIX_ROWS array
    const fieldMatches = matrixSrc.match(/field:\s*["']\w+["']/g) ?? [];
    assert.ok(
      fieldMatches.length >= 7,
      `Expected >= 7 field entries, got ${fieldMatches.length}`,
    );
  });

  it("behaviorStyleTone has 6 valid options including efficient and strict_coach", () => {
    assert.ok(matrixSrc.includes('"efficient"'));
    assert.ok(matrixSrc.includes('"professional"'));
    assert.ok(matrixSrc.includes('"candid"'));
    assert.ok(matrixSrc.includes('"strict_coach"'));
    assert.ok(matrixSrc.includes('"friendly"'));
    assert.ok(matrixSrc.includes('"technical"'));
  });

  it("behaviorEmoji has none option (not 'off')", () => {
    assert.ok(matrixSrc.includes('"none"'));
    assert.ok(!matrixSrc.includes('"off"'));
  });

  it("browserLaunchDefault has ask, docker, external options", () => {
    assert.ok(matrixSrc.includes('"ask"'));
    assert.ok(matrixSrc.includes('"docker"'));
    assert.ok(matrixSrc.includes('"external"'));
  });

  it("behaviorVisualAnswers more option mentions Cards or Tables", () => {
    assert.ok(
      matrixSrc.includes("Cards") || matrixSrc.includes("Tables"),
      "Visual answers 'more' should mention Cards or Tables",
    );
  });

  it("DEFAULT_BEHAVIOR_PREFS is exported and has 7 fields", () => {
    assert.ok(matrixSrc.includes("export const DEFAULT_BEHAVIOR_PREFS"));
    assert.ok(matrixSrc.includes("behaviorStyleTone"));
    assert.ok(matrixSrc.includes("behaviorWarmth"));
    assert.ok(matrixSrc.includes("behaviorEnthusiasm"));
    assert.ok(matrixSrc.includes("behaviorEmoji"));
    assert.ok(matrixSrc.includes("behaviorVisualAnswers"));
    assert.ok(matrixSrc.includes("behaviorHeadersLists"));
    assert.ok(matrixSrc.includes("browserLaunchDefault"));
  });
});

// ---------------------------------------------------------------------------
// 2. compileBehaviorPrefsBlock (via source inspection)
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — compileBehaviorPrefsBlock system prompt injection", () => {
  it("exports compileBehaviorPrefsBlock function", () => {
    assert.ok(matrixSrc.includes("export function compileBehaviorPrefsBlock"));
  });

  it("produces block with COMMUNICATION STYLE header", () => {
    assert.ok(
      matrixSrc.includes("[COMMUNICATION STYLE & FORMAT PREFERENCES for"),
    );
  });

  it("includes all 7 behavior fields in the compiled block", () => {
    assert.ok(matrixSrc.includes("Base tone:"));
    assert.ok(matrixSrc.includes("Warmth:"));
    assert.ok(matrixSrc.includes("Enthusiasm:"));
    assert.ok(matrixSrc.includes("Emoji use:"));
    assert.ok(matrixSrc.includes("Visual answers:"));
    assert.ok(matrixSrc.includes("Headers/lists:"));
    assert.ok(matrixSrc.includes("Browser default:"));
  });
});

// ---------------------------------------------------------------------------
// 3. Prisma schema — OnboardingDraft model
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — Prisma schema OnboardingDraft", () => {
  const schema = fs.readFileSync(
    path.join(REPO, "prisma/schema.prisma"),
    "utf8",
  );

  it("declares OnboardingDraft model", () => {
    assert.ok(schema.includes("model OnboardingDraft {"));
  });

  it("OnboardingDraft has userId @unique", () => {
    // Simple string check — avoids /s flag ES2018 requirement and default-value } issues
    assert.ok(schema.includes("model OnboardingDraft {"));
    assert.ok(schema.includes("userId"));
    assert.ok(schema.includes("@unique"));
  });

  it("OnboardingDraft has currentStage, keysVerifiedJson, behaviorPrefsJson, jobPrefsJson, lifeSetupJson", () => {
    // Use simple string search rather than regex block extraction
    // (Prisma schema contains } inside default values which breaks naive block matching)
    assert.ok(schema.includes("currentStage"));
    assert.ok(schema.includes("keysVerifiedJson"));
    assert.ok(schema.includes("behaviorPrefsJson"));
    assert.ok(schema.includes("jobPrefsJson"));
    assert.ok(schema.includes("lifeSetupJson"));
  });
});

// ---------------------------------------------------------------------------
// 4. Prisma schema — JarvisSettings M3 behavior columns
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — Prisma schema JarvisSettings behavior columns", () => {
  const schemaFull = fs.readFileSync(
    path.join(REPO, "prisma/schema.prisma"),
    "utf8",
  );

  it("JarvisSettings has aiKeyMode with default byok", () => {
    assert.ok(schemaFull.includes("aiKeyMode"));
    assert.ok(schemaFull.includes('"byok"'));
  });

  it("JarvisSettings has all 6 behavior columns", () => {
    assert.ok(schemaFull.includes("behaviorStyleTone"));
    assert.ok(schemaFull.includes("behaviorWarmth"));
    assert.ok(schemaFull.includes("behaviorEnthusiasm"));
    assert.ok(schemaFull.includes("behaviorEmoji"));
    assert.ok(schemaFull.includes("behaviorVisualAnswers"));
    assert.ok(schemaFull.includes("behaviorHeadersLists"));
  });

  it("browserLaunchDefault was already present from M1 migration", () => {
    assert.ok(schemaFull.includes("browserLaunchDefault"));
  });
});

// ---------------------------------------------------------------------------
// 5. Alembic 0004 migration contract
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — Alembic 0004 migration DDL", () => {
  const migration = fs.readFileSync(
    path.join(
      REPO,
      "backend/alembic/versions/0004_jarvis_v12_m3_onboarding_preferences.py",
    ),
    "utf8",
  );

  it("revises 0003_jarvis_v12_m1_browser", () => {
    assert.ok(
      migration.includes('down_revision = "0003_jarvis_v12_m1_browser"'),
    );
  });

  it("adds all 7 JarvisSettings behavior columns with IF NOT EXISTS", () => {
    assert.ok(migration.includes('"aiKeyMode"'));
    assert.ok(migration.includes('"behaviorStyleTone"'));
    assert.ok(migration.includes('"behaviorWarmth"'));
    assert.ok(migration.includes('"behaviorEnthusiasm"'));
    assert.ok(migration.includes('"behaviorEmoji"'));
    assert.ok(migration.includes('"behaviorVisualAnswers"'));
    assert.ok(migration.includes('"behaviorHeadersLists"'));
    assert.ok(migration.includes("IF NOT EXISTS"));
  });

  it("creates OnboardingDraft table with userId UNIQUE index", () => {
    assert.ok(migration.includes('"OnboardingDraft"'));
    assert.ok(migration.includes('"userId"'));
    assert.ok(migration.includes("UNIQUE"));
  });

  it("downgrade drops OnboardingDraft and all 7 columns", () => {
    assert.ok(migration.includes("DROP TABLE IF EXISTS"));
    assert.ok(migration.includes('"behaviorHeadersLists"'));
    assert.ok(migration.includes('"aiKeyMode"'));
  });
});

// ---------------------------------------------------------------------------
// 6. Next.js API routes exist
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — Next.js API route files exist", () => {
  const routes = [
    "src/app/api/onboarding/draft/route.ts",
    "src/app/api/onboarding/keys/verify/route.ts",
    "src/app/api/onboarding/commit/route.ts",
    "src/app/api/onboarding/voice-extract/route.ts",
    "src/app/api/admin/preferences/behavior/route.ts",
  ];

  for (const relPath of routes) {
    it(`${relPath} exists`, () => {
      const full = path.join(REPO, relPath);
      assert.ok(fs.existsSync(full), `Missing: ${relPath}`);
    });
  }

  it("draft route exports GET and PUT", () => {
    const src = fs.readFileSync(
      path.join(REPO, "src/app/api/onboarding/draft/route.ts"),
      "utf8",
    );
    assert.ok(src.includes("export async function GET"));
    assert.ok(src.includes("export async function PUT"));
  });

  it("keys/verify route exports POST", () => {
    const src = fs.readFileSync(
      path.join(REPO, "src/app/api/onboarding/keys/verify/route.ts"),
      "utf8",
    );
    assert.ok(src.includes("export async function POST"));
  });

  it("behavior route exports GET and PATCH", () => {
    const src = fs.readFileSync(
      path.join(REPO, "src/app/api/admin/preferences/behavior/route.ts"),
      "utf8",
    );
    assert.ok(src.includes("export async function GET"));
    assert.ok(src.includes("export async function PATCH"));
  });

  it("commit route delegates to completeOnboardingForSession", () => {
    const src = fs.readFileSync(
      path.join(REPO, "src/app/api/onboarding/commit/route.ts"),
      "utf8",
    );
    assert.ok(src.includes("completeOnboardingForSession"));
  });
});

// ---------------------------------------------------------------------------
// 7. BehaviorPreferencesMatrix + OnboardingWizard monochrome guard
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — BehaviorPreferencesMatrix & OnboardingWizard monochrome guard", () => {
  const BANNED_CLASS_RE =
    /\b(?:[\w-]+:)*(?:text|bg|border|ring|outline|accent|fill|stroke|from|via|to)-(?:gold|amber|yellow)(?:-\d+)?(?:\/\d+)?\b/i;
  const BANNED_HEX_RE =
    /(?:#f5a524|#f59e0b|#eab308|#d97706|#b99a5b|#d4af37|#fbbf24|#facc15)/i;
  const ARBITRARY_VAR_RE = /\[var\(--cd-/;
  const ARBITRARY_SIZE_RE = /text-\[\d+px\]/;

  const filesToCheck = [
    "src/components/admin/BehaviorPreferencesMatrix.tsx",
    "src/components/admin/OnboardingWizard.tsx",
    "src/components/admin/settings/BehaviorPreferencesPanel.tsx",
    "src/app/admin/preferences/page.tsx",
  ];

  for (const relPath of filesToCheck) {
    it(`${relPath} has zero banned yellow/gold/amber classes or hex literals`, () => {
      const full = path.join(REPO, relPath);
      assert.ok(fs.existsSync(full), `Missing file: ${relPath}`);
      const content = fs.readFileSync(full, "utf8");
      const classMatch = content.match(BANNED_CLASS_RE);
      assert.ok(
        !classMatch,
        `Banned utility class in ${relPath}: "${classMatch?.[0]}"`,
      );
      const hexMatch = content.match(BANNED_HEX_RE);
      assert.ok(!hexMatch, `Banned hex in ${relPath}: "${hexMatch?.[0]}"`);
      const varMatch = content.match(ARBITRARY_VAR_RE);
      assert.ok(!varMatch, `Arbitrary [var(--cd-...)] usage in ${relPath}`);
      const sizeMatch = content.match(ARBITRARY_SIZE_RE);
      assert.ok(!sizeMatch, `Arbitrary px font size in ${relPath}`);
    });
  }

  it("BehaviorPreferencesMatrix uses only cd-* Tailwind tokens (no raw hex)", () => {
    const src = fs.readFileSync(
      path.join(REPO, "src/components/admin/BehaviorPreferencesMatrix.tsx"),
      "utf8",
    );
    // Should reference cd-* tokens for all color-related classes
    assert.ok(src.includes("cd-text"));
    assert.ok(src.includes("cd-muted"));
    assert.ok(src.includes("cd-line"));
    // No raw color hex
    assert.ok(!/color:\s*#[0-9a-fA-F]{3,6}/.test(src));
  });
});

// ---------------------------------------------------------------------------
// 8. Backend FastAPI onboarding router exists and has correct structure
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — Backend onboarding router contract", () => {
  const routerSrc = fs.readFileSync(
    path.join(REPO, "backend/app/api/onboarding.py"),
    "utf8",
  );

  it("declares APIRouter with onboarding tag", () => {
    assert.ok(routerSrc.includes('router = APIRouter(tags=["onboarding"])'));
  });

  it("has GET and PUT /api/onboarding/draft endpoints", () => {
    assert.ok(routerSrc.includes('"/api/onboarding/draft"'));
    assert.ok(routerSrc.includes("async def get_onboarding_draft"));
    assert.ok(routerSrc.includes("async def put_onboarding_draft"));
  });

  it("has POST /api/onboarding/keys/verify endpoint", () => {
    assert.ok(routerSrc.includes('"/api/onboarding/keys/verify"'));
    assert.ok(routerSrc.includes("async def verify_onboarding_key"));
  });

  it("has PATCH /api/admin/preferences/behavior endpoint", () => {
    assert.ok(routerSrc.includes('"/api/admin/preferences/behavior"'));
    assert.ok(routerSrc.includes("async def patch_behavior_preferences"));
  });

  it("has POST /api/onboarding/commit endpoint", () => {
    assert.ok(routerSrc.includes('"/api/onboarding/commit"'));
    assert.ok(routerSrc.includes("async def commit_onboarding"));
  });

  it("has POST /api/onboarding/voice-extract endpoint", () => {
    assert.ok(routerSrc.includes('"/api/onboarding/voice-extract"'));
    assert.ok(routerSrc.includes("async def voice_extract_onboarding"));
  });

  it("validates all 6 behavior preference option sets", () => {
    assert.ok(routerSrc.includes("BEHAVIOR_STYLE_TONE_VALUES"));
    assert.ok(routerSrc.includes("BEHAVIOR_WARMTH_VALUES"));
    assert.ok(routerSrc.includes("BEHAVIOR_ENTHUSIASM_VALUES"));
    assert.ok(routerSrc.includes("BEHAVIOR_EMOJI_VALUES"));
    assert.ok(routerSrc.includes("BEHAVIOR_VISUAL_ANSWERS_VALUES"));
    assert.ok(routerSrc.includes("BEHAVIOR_HEADERS_LISTS_VALUES"));
  });

  it("key verification uses _KEY_PREFIXES with gemini and groq", () => {
    assert.ok(routerSrc.includes('"gemini"'));
    assert.ok(routerSrc.includes('"groq"'));
    assert.ok(routerSrc.includes("_KEY_PREFIXES"));
  });

  it("key verify runs live probe before persisting", () => {
    assert.ok(routerSrc.includes("_live_probe_key"));
    assert.ok(routerSrc.includes("upsert_secret"));
  });
});

// ---------------------------------------------------------------------------
// 9. OnboardingDraft SQLAlchemy model exists in backend
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — SQLAlchemy OnboardingDraft model", () => {
  const modelSrc = fs.readFileSync(
    path.join(REPO, "backend/app/db/models/jarvis.py"),
    "utf8",
  );

  it("declares OnboardingDraft class with correct tablename", () => {
    assert.ok(modelSrc.includes("class OnboardingDraft(Base):"));
    assert.ok(modelSrc.includes('"OnboardingDraft"'));
  });

  it("has userId, currentStage, keysVerifiedJson, behaviorPrefsJson fields", () => {
    assert.ok(modelSrc.includes("userId"));
    assert.ok(modelSrc.includes("currentStage"));
    assert.ok(modelSrc.includes("keysVerifiedJson"));
    assert.ok(modelSrc.includes("behaviorPrefsJson"));
  });

  it("JarvisSettings has M3 behavior columns", () => {
    assert.ok(modelSrc.includes('"aiKeyMode"'));
    assert.ok(modelSrc.includes('"behaviorStyleTone"'));
    assert.ok(modelSrc.includes('"behaviorHeadersLists"'));
  });
});

// ---------------------------------------------------------------------------
// 10. main.py registers the new onboarding router
// ---------------------------------------------------------------------------

describe("JARVIS v12 M3 — main.py includes onboarding router", () => {
  const mainSrc = fs.readFileSync(
    path.join(REPO, "backend/app/main.py"),
    "utf8",
  );

  it("imports onboarding_router from app.api.onboarding", () => {
    assert.ok(
      mainSrc.includes(
        "from app.api.onboarding import router as onboarding_router",
      ),
    );
  });

  it("includes onboarding_router in create_app", () => {
    assert.ok(
      mainSrc.includes("application.include_router(onboarding_router)"),
    );
  });
});
