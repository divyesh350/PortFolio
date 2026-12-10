import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("JARVIS v12 M5 — Launch Polish, Founder Analytics & Eval Gate", () => {
  it("exposes /admin/saas-metrics dashboard with strict monochrome cd-* tokens", () => {
    for (const rel of [
      "src/app/api/admin/saas-metrics/route.ts",
      "src/app/admin/(dashboard)/saas-metrics/page.tsx",
      "src/components/admin/analytics/SaasMetricsDashboard.tsx",
    ]) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing ${rel}`);
    }

    const dash = read(
      "src/components/admin/analytics/SaasMetricsDashboard.tsx",
    );
    assert.ok(!/(yellow|gold|amber|#[0-9a-fA-F]{3,6})/.test(dash));
  });

  it("exposes public /u/[username] route with Powered by JARVIS OS viral badge", () => {
    const pageSrc = read("src/app/u/[username]/page.tsx");
    assert.ok(pageSrc.includes("Powered by JARVIS OS"));
    assert.ok(pageSrc.includes("RESERVED_SLUGS"));
    assert.ok(pageSrc.includes("RecruiterAiWidget"));

    const widgetSrc = read("src/components/portfolio/recruiter-ai-widget.tsx");
    assert.ok(widgetSrc.includes("showPoweredByBadge"));
    assert.ok(widgetSrc.includes("Powered by JARVIS OS"));
  });

  it("includes v12 S10 golden evals file", () => {
    const s10 = read("tests/evals/golden/s10-v12-capabilities.jsonl");
    const lines = s10.trim().split("\n");
    assert.ok(lines.length >= 6);
  });
});
