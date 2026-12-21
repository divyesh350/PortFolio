/**
 * @file jarvis-v10-ui-monochrome.test.ts
 * @description Enforces the AGENTS.md monochrome command-deck rule across
 *              /admin, src/app/(jarvis), and src/components/jarvis — ensuring
 *              zero yellow/gold/amber Tailwind utility classes or gold CSS tokens leak in.
 *
 * @author Divyesh
 * @created 2026-12-17
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const TARGET_DIRS = [
  "src/app/(jarvis)",
  "src/app/admin",
  "src/components/jarvis",
];

const FORBIDDEN_TOKEN_RE =
  /\b(?:text|bg|border|ring|from|to|via|fill|stroke)-(?:yellow|amber|gold)-\d{2,3}\b|--color-gold\b/;

const WAVE1_STRICT_MONOCHROME_FILES = [
  "src/styles/tokens/admin.css",
  "src/components/jarvis/today/command.css",
  "src/components/jarvis/today/neural-core-canvas.tsx",
  "src/components/jarvis/jarvis-brand-mark.tsx",
  "src/components/jarvis/chat/composer-panel.tsx",
  "src/components/jarvis/chat/use-chat-workspace.tsx",
  "src/components/jarvis/turn-action-cards.tsx",
];

const FORBIDDEN_AMBER_OR_NEON_RE =
  /#(?:fbbf24|f3b058|f59e0b|41dde4|5facff|ae90ff|5de3a5|ff6d70|80cede)\b|98\s*,\s*214\s*,\s*231|243\s*,\s*176\s*,\s*88/i;

const NO_CD_WARN_FILES = [
  "src/components/jarvis/chat/composer-panel.tsx",
  "src/components/jarvis/chat/use-chat-workspace.tsx",
  "src/components/jarvis/turn-action-cards.tsx",
];

const FORBIDDEN_BRAND_SVG_RE =
  /linearGradient|radialGradient|feGaussianBlur|drop-shadow/;

function walkFiles(dir: string): string[] {
  const abs = path.resolve(process.cwd(), dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(path.relative(process.cwd(), full)));
    } else if (/\.(?:ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("jarvis-v10-ui-monochrome", () => {
  it("has zero yellow, amber, or gold utility classes in admin and JARVIS HUD", () => {
    const violations: string[] = [];
    for (const dir of TARGET_DIRS) {
      for (const file of walkFiles(dir)) {
        const lines = fs.readFileSync(file, "utf8").split("\n");
        lines.forEach((line, idx) => {
          if (FORBIDDEN_TOKEN_RE.test(line)) {
            violations.push(
              `${path.relative(process.cwd(), file)}:${idx + 1}: ${line.trim()}`,
            );
          }
        });
      }
    }
    assert.deepEqual(violations, []);
  });

  it("has zero amber or retired neon hex/rgb leaks in v16 monochrome files", () => {
    const violations: string[] = [];
    for (const rel of WAVE1_STRICT_MONOCHROME_FILES) {
      const full = path.resolve(process.cwd(), rel);
      assert.ok(fs.existsSync(full), `Expected file to exist: ${rel}`);
      const lines = fs.readFileSync(full, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (FORBIDDEN_AMBER_OR_NEON_RE.test(line)) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    for (const rel of NO_CD_WARN_FILES) {
      const full = path.resolve(process.cwd(), rel);
      const lines = fs.readFileSync(full, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (/\bcd-warn\b/.test(line)) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    const brandContent = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/components/jarvis/jarvis-brand-mark.tsx",
      ),
      "utf8",
    );
    assert.equal(FORBIDDEN_BRAND_SVG_RE.test(brandContent), false);
    assert.deepEqual(violations, []);
  });
});
