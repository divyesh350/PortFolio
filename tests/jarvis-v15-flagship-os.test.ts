/**
 * JARVIS v15 flagship OS regression guards.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  matchesTier1BriefIntent,
  shouldBailTier1FastRead,
} from "../src/server/jarvis/router/tier1-fast-read";

const REPO = process.cwd();

describe("v15 Tier-1 fast read guards", () => {
  it("bails on analytical and mutation verbs", () => {
    assert.equal(shouldBailTier1FastRead("why is my loan high"), true);
    assert.equal(shouldBailTier1FastRead("add a task and log expense"), true);
  });

  it("matches brief reads without bail-out", () => {
    assert.equal(matchesTier1BriefIntent("read today's brief"), true);
    assert.equal(matchesTier1BriefIntent("suggest a better brief"), false);
  });
});

describe("v15 migration and isolation", () => {
  it("0012 enables RLS on tenant v15 tables", () => {
    const sql = fs.readFileSync(
      path.join(
        REPO,
        "backend/alembic/versions/0012_jarvis_v15_flagship_os.py",
      ),
      "utf8",
    );
    assert.match(sql, /0012_jarvis_v15_flagship_os/);
    assert.match(sql, /JarvisApiToken/);
    assert.match(sql, /REVOKE ALL ON TABLE "\{tbl\}" FROM jarvis_app/);
    assert.match(sql, /OwnerTerminalSession/);
  });

  it("ui_command allowlist rejects external URLs", () => {
    const bus = fs.readFileSync(
      path.join(
        REPO,
        "src/components/admin/command-center/CommandCenterUiBus.tsx",
      ),
      "utf8",
    );
    assert.match(bus, /ALLOWED_ACTIONS/);
    assert.doesNotMatch(bus, /https?:/);
  });

  it("kokoro worker isolated from app imports", () => {
    const worker = fs.readFileSync(
      path.join(REPO, "src/workers/kokoro-tts.worker.ts"),
      "utf8",
    );
    assert.doesNotMatch(worker, /from "next/);
  });

  it("owner terminal uses dynamic xterm import only in HQ widget", () => {
    const panel = fs.readFileSync(
      path.join(
        REPO,
        "src/components/admin/command-center/owner/OwnerXtermPanel.tsx",
      ),
      "utf8",
    );
    assert.match(panel, /import\("@xterm\/xterm"\)/);
  });

  it("documents v15 PRD path", () => {
    const prd = fs.readFileSync(
      path.join(REPO, "docs/jarvis-v15-flagship-os-prd.md"),
      "utf8",
    );
    assert.match(prd, /0012_jarvis_v15_flagship_os/);
  });
});
