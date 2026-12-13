/**
 * JARVIS v14 dual-plane Command Center regression guards.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const REPO = process.cwd();

describe("v14 plane bundle guards", () => {
  it("tenant micro-apps exclude obsidian route", () => {
    const micro = fs.readFileSync(
      path.join(
        REPO,
        "src/components/admin/command-center/widgets/MicroAppsWidget.tsx",
      ),
      "utf8",
    );
    assert.doesNotMatch(micro, /\/obsidian/);
  });

  it("migration 0011 revokes jarvis_app on owner tables", () => {
    const sql = fs.readFileSync(
      path.join(REPO, "backend/alembic/versions/0011_jarvis_v14_agentic_os.py"),
      "utf8",
    );
    assert.match(sql, /REVOKE ALL ON TABLE "\{tbl\}" FROM jarvis_app/);
    assert.match(sql, /OwnerOpsSkill/);
  });

  it("iframe sandbox omits allow-same-origin", () => {
    const modal = fs.readFileSync(
      path.join(
        REPO,
        "src/components/admin/command-center/ArtifactViewerModal.tsx",
      ),
      "utf8",
    );
    assert.match(modal, /sandbox="allow-scripts allow-forms"/);
    assert.doesNotMatch(modal, /allow-same-origin/);
  });

  it("documents owner personal bridge path", () => {
    const prd = fs.readFileSync(
      path.join(REPO, "docs/jarvis-v14-agentic-os-prd.md"),
      "utf8",
    );
    assert.match(prd, /\/api\/owner\/personal\/command-center/);
  });
});
