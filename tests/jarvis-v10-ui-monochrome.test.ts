/**
 * @file jarvis-v10-ui-monochrome.test.ts
 * @description P6 CI regression guard ensuring the entire `/admin/**` platform,
 *              shared shell, UI primitives, and `.admin-command-deck` tokens stay
 *              strictly monochrome black-and-white (matching Today and Chat with
 *              zero yellow/gold/amber accents), while keeping public `/` Iron Man
 *              portfolio styling untouched.
 *
 * @responsibilities
 * - Scan all `.ts` and `.tsx` files in `src/app/admin`, `src/components/admin`,
 *   `src/components/shell`, `src/components/ui`, and `src/components/**` for
 *   banned yellow/gold/amber classes, component-level hex colors, and arbitrary
 *   `var(--cd-...)` / font-size overrides.
 * - Assert `src/lib/design/tokens.css` has been consolidated into `src/app/globals.css`.
 * - Assert `.admin-command-deck` in `src/app/globals.css` enforces monochrome tokens & fonts.
 * - Assert public portfolio `:root` Iron Man palette (`#b99a5b`) remains untouched.
 *
 * @dependencies
 * - node:test, node:assert/strict, node:fs, node:path
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.cwd();

const ADMIN_SCAN_DIRS = [
  "src/app/admin",
  "src/components/admin",
  "src/components/shell",
  "src/components/ui",
];

const COMMAND_CENTER_DIR = "src/components/admin/command-center";

const BANNED_CLASS_RE =
  /\b(?:[\w-]+:)*(?:text|bg|border|ring|outline|accent|fill|stroke|from|via|to)-(?:gold|amber|yellow)(?:-\d+)?(?:\/\d+)?\b/i;

const BANNED_HEX_RE =
  /(?:#f5a524|#f59e0b|#eab308|#d97706|#b99a5b|#d4af37|#fbbf24|#facc15|#fef08a|#fef9c3|#fffbeb|%23b99a5b)/i;

function walkSourceFiles(relDir: string): string[] {
  const absDir = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(path.join(relDir, entry.name)));
    } else if (/\.(tsx?|css)$/.test(entry.name)) {
      results.push(path.join(relDir, entry.name));
    }
  }
  return results;
}

describe("JARVIS v10 P6 — Admin Monochrome Command Deck Guard", () => {
  it("has zero yellow/gold/amber Tailwind classes or hex literals across all /admin, shell, UI, and design token files", () => {
    const files = ADMIN_SCAN_DIRS.flatMap(walkSourceFiles);
    assert.ok(files.length >= 60, "Expected >= 60 admin/UI files scanned");

    const violations: string[] = [];
    for (const relPath of files) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      const classMatch = content.match(BANNED_CLASS_RE);
      if (classMatch) {
        violations.push(`${relPath}: banned utility class "${classMatch[0]}"`);
      }
      const hexMatch = content.match(BANNED_HEX_RE);
      if (hexMatch) {
        violations.push(`${relPath}: banned yellow/gold hex "${hexMatch[0]}"`);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Monochrome UI guard failed:\n${violations.join("\n")}`,
    );
  });

  it("centralizes all colors & typography in globals.css without component hex or cd-var brackets", () => {
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, "src/lib/design/tokens.css")),
      false,
      "src/lib/design/tokens.css must stay consolidated into src/app/globals.css",
    );

    const componentFiles = walkSourceFiles("src/components");
    const violations: string[] = [];

    for (const relPath of componentFiles) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, "");

      if (/\[var\(--cd-/i.test(codeOnly)) {
        violations.push(
          `${relPath}: uncentralized [var(--cd-...)] bracket class`,
        );
      }
      if (relPath.endsWith(".tsx")) {
        const hexMatch = codeOnly.match(/#[0-9a-fA-F]{3,8}\b/);
        if (hexMatch) {
          violations.push(`${relPath}: raw hex color "${hexMatch[0]}" in TSX`);
        }
        const arbFontMatch = codeOnly.match(
          /\btext-\[(?:9|10|11|12|13|14|15)px\]/,
        );
        if (arbFontMatch) {
          violations.push(
            `${relPath}: uncentralized font size "${arbFontMatch[0]}" (use globals.css theme scale)`,
          );
        }
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Design system centralization guard failed:\n${violations.join("\n")}`,
    );
  });

  it("enforces monochrome .admin-command-deck CSS tokens in globals.css while preserving public Iron Man :root tokens", () => {
    const globalsCss = fs.readFileSync(
      path.join(REPO_ROOT, "src/app/globals.css"),
      "utf8",
    );
    // Scoped admin deck override must be monochrome and single-source
    const adminBlockMatch = globalsCss.match(
      /\.admin-command-deck\s*\{[\s\S]*?\n\}/,
    );
    assert.ok(
      adminBlockMatch,
      "Expected .admin-command-deck block in globals.css",
    );
    assert.match(adminBlockMatch[0], /--cd-bg:\s*#0b0b0c/i);
    assert.match(adminBlockMatch[0], /--cd-signal:\s*#e9e9e7/i);
    assert.match(adminBlockMatch[0], /--color-gold:\s*var\(--cd-text\)/i);
    assert.match(adminBlockMatch[0], /--font-display:\s*var\(--cd-font-sans\)/);
    assert.ok(!/#b99a5b|#f59e0b|#f5a524/i.test(adminBlockMatch[0]));

    // Public portfolio :root Iron Man palette must remain intact
    const rootBlockMatch = globalsCss.match(/:root\s*\{[\s\S]*?\n\}/);
    assert.ok(rootBlockMatch, "Expected :root block in globals.css");
    assert.match(rootBlockMatch[0], /--color-gold:\s*#b99a5b/i);
    assert.match(rootBlockMatch[0], /--color-iron-trim:\s*#d8aa4e/i);
  });

  it("forbids undefined color utility tokens across admin and UI components", () => {
    const files = ADMIN_SCAN_DIRS.flatMap(walkSourceFiles);
    const undefinedTokenRe =
      /\b(?:text-void|bg-void|bg-surface-2|bg-bg-elev|border-void|border-surface-2)\b/;
    const violations: string[] = [];

    for (const relPath of files) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      const match = content.match(undefinedTokenRe);
      if (match) {
        violations.push(`${relPath}: undefined utility class "${match[0]}"`);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Undefined UI token guard failed:\n${violations.join("\n")}`,
    );
  });

  it("ensures global overlays (CommandPalette & mobile Sidebar) use native dialog Escape dismissal", () => {
    const paletteSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/ui/command-palette.tsx"),
      "utf8",
    );
    const sidebarSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/shell/Sidebar.tsx"),
      "utf8",
    );
    assert.match(paletteSrc, /<dialog[\s\S]*onCancel=/);
    assert.match(paletteSrc, /event\.key\s*!==\s*"Escape"/);
    assert.match(sidebarSrc, /<dialog[\s\S]*onCancel=/);
  });

  it("scans command-center subtree for banned hues and arbitrary pixel font sizes", () => {
    const files = walkSourceFiles(COMMAND_CENTER_DIR);
    assert.ok(files.length >= 8, "Expected command-center widget files");
    const violations: string[] = [];
    for (const relPath of files) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      const classMatch = content.match(BANNED_CLASS_RE);
      if (classMatch) {
        violations.push(`${relPath}: banned utility "${classMatch[0]}"`);
      }
      if (/text-\[\d+px\]/.test(content)) {
        violations.push(`${relPath}: arbitrary pixel font size`);
      }
      if (/\[var\(--cd-/i.test(content)) {
        violations.push(`${relPath}: uncategorized cd var bracket class`);
      }
    }
    assert.deepEqual(violations, []);
  });

  it("ensures Chat ActionChips stay interactive for habit and task toggles", () => {
    const chatSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/admin/chat/CommandChatV9.tsx"),
      "utf8",
    );
    assert.match(chatSrc, /isToggleableChip/);
    assert.match(
      chatSrc,
      /handleQuickChip\(\s*msg\.id,\s*initialChip\.id,\s*chip\s*,?\s*\)/,
    );
  });
});
