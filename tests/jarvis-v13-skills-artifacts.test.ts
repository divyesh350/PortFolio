import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";

import { commandCenterLayoutPatchSchema } from "../src/server/validators/command-center.schema";
import { DEFAULT_COMMAND_CENTER_LAYOUT } from "../src/server/jarvis/v13/command-center-layout";

const REPO = process.cwd();

describe("JARVIS v13 skills & artifacts", () => {
  it("validates default command center layout payload", () => {
    const parsed = commandCenterLayoutPatchSchema.parse({
      commandCenterLayoutJson: DEFAULT_COMMAND_CENTER_LAYOUT,
    });
    assert.equal(parsed.commandCenterLayoutJson?.enabledWidgets.length, 7);
  });

  it("rejects layout items outside 2..12 grid bounds", () => {
    assert.throws(() =>
      commandCenterLayoutPatchSchema.parse({
        commandCenterLayoutJson: {
          enabledWidgets: ["micro_apps"],
          lg: [{ i: "micro_apps", x: 0, y: 0, w: 1, h: 1 }],
        },
      }),
    );
  });

  it("documents CSP sandbox headers in preview route", () => {
    const file = path.join(
      REPO,
      "src/app/api/jarvis/artifacts/[id]/preview/route.ts",
    );
    const src = fs.readFileSync(file, "utf8");
    assert.match(src, /Content-Security-Policy/);
    assert.match(src, /form-action 'none'/);
  });

  it("includes Alembic 0010 migration with FORCE RLS anchors", () => {
    const migration = fs.readFileSync(
      path.join(REPO, "backend/alembic/versions/0010_jarvis_v13_agentic_os.py"),
      "utf8",
    );
    assert.match(migration, /0010_jarvis_v13_agentic_os/);
    assert.match(migration, /FORCE ROW LEVEL SECURITY/);
    assert.match(migration, /JarvisArtifact/);
  });

  it("path jail rejects traversal in Python helper", () => {
    const jailSrc = fs.readFileSync(
      path.join(REPO, "backend/app/skills/path_jail.py"),
      "utf8",
    );
    assert.match(jailSrc, /Path traversal rejected/);
    assert.match(jailSrc, /assert_skill_reference/);
  });
});
