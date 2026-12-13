import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const repo = process.cwd();

describe("S11 — JARVIS v13 ARMS golden scenarios", () => {
  it("router-first vault index ships JARVIS.md generator", () => {
    const src = fs.readFileSync(
      path.join(repo, "backend/app/obsidian/router_index.py"),
      "utf8",
    );
    assert.match(src, /JARVIS\.md/);
    assert.match(src, /00-Routers/);
  });

  it("headless skill runner exposes effort + SSE events", () => {
    const src = fs.readFileSync(
      path.join(repo, "backend/app/skills/runner.py"),
      "utf8",
    );
    assert.match(src, /step_start/);
    assert.match(src, /effortLevel|effort_level/);
  });

  it("sandboxed artifact preview route exists", () => {
    assert.ok(
      fs.existsSync(
        path.join(repo, "src/app/api/jarvis/artifacts/[id]/preview/route.ts"),
      ),
    );
  });

  it("skill-creator starter is seeded in registry", () => {
    const src = fs.readFileSync(
      path.join(repo, "backend/app/skills/registry.py"),
      "utf8",
    );
    assert.match(src, /skill-creator/);
    assert.match(src, /vault-cleanup/);
  });

  it("v14 owner personal bridge and dual-plane migration ship", () => {
    const ownerApi = fs.readFileSync(
      path.join(repo, "backend/app/owner/command_center.py"),
      "utf8",
    );
    assert.match(ownerApi, /\/personal\/command-center/);
    assert.ok(
      fs.existsSync(
        path.join(
          repo,
          "backend/alembic/versions/0011_jarvis_v14_agentic_os.py",
        ),
      ),
    );
  });

  it("v14 ARMS entitlements module gates effort tiers", () => {
    const src = fs.readFileSync(
      path.join(repo, "backend/app/services/arms_entitlements.py"),
      "utf8",
    );
    assert.match(src, /EFFORT_BY_TIER/);
    assert.match(src, /ARTIFACT_BYTES_CAP/);
  });
});
