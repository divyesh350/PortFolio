/**
 * Wave 4 remaining UI honesty: Today freshness, Skills versions, Settings health,
 * Brain cap, Mail sender. Source assertions keep the command-deck surfaces honest.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("Wave 4 UI honesty", () => {
  it("Today pulse distinguishes missing snapshot from zero counts and shows freshness", () => {
    const overview = read("src/components/jarvis/today/overview-panel.tsx");
    const types = read("src/components/jarvis/types.ts");
    assert.match(types, /generatedAt/);
    assert.match(overview, /generatedAt|freshness/);
    assert.match(overview, /unavailable|Today snapshot/);
    assert.doesNotMatch(overview, /memCount\/100/);
    assert.match(overview, /todayError/);
    assert.match(overview, /Stale|unavailable/);
    assert.doesNotMatch(overview, /label: "Memory",\s*pct: 0/);
  });

  it("Skills catalog exposes version history and a run modal with cancel", () => {
    const catalog = read("src/components/jarvis/skills/catalog-panel.tsx");
    const workspace = read(
      "src/components/jarvis/skills/use-skills-workspace.tsx",
    );
    assert.match(catalog, /version/i);
    assert.match(catalog, /History|Versions/);
    assert.match(workspace, /\/versions/);
    assert.match(catalog, /Stop|Cancel/);
    assert.match(catalog, /aria-modal/);
    assert.match(catalog, /ConfirmDialog/);
    assert.match(workspace, /catalogError|loadError/);
  });

  it("Settings models panel shows LLM provider health", () => {
    const models = read("src/components/jarvis/settings/models-panel.tsx");
    const workspace = read(
      "src/components/jarvis/settings/use-settings-workspace.tsx",
    );
    assert.match(workspace, /\/api\/settings\/llm-health/);
    assert.match(models, /llmHealth|provider health|Provider health/i);
    assert.match(models, /llmHealthStatus|health unavailable|Could not load/i);
  });

  it("Brain facts request more than 100 rows and label conflicts", () => {
    const panel = read("src/components/jarvis/brain/facts-privacy-panel.tsx");
    assert.match(panel, /limit: "250"|limit: '250'|limit: "200"/);
    assert.match(panel, /conflict|needs review/i);
    assert.match(panel, /up to 250/);
    assert.doesNotMatch(panel, /up to 100/);
    assert.match(panel, /Could not load saved facts|facts unavailable/i);
  });

  it("Mail detail shows sender and attachments", () => {
    const mail = read("src/app/(jarvis)/mail/page.tsx");
    assert.match(mail, /sender|detail\.from/);
    assert.doesNotMatch(
      mail,
      /detail\.sender \|\| detail\.from \|\| detail\.to/,
    );
    assert.match(mail, /attachment/i);
    assert.match(mail, /Attachments unavailable/);
  });
});
