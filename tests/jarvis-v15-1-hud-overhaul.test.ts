/**
 * JARVIS v15.1 HUD overhaul regression guards.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const REPO = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

describe("v15.1 chat hygiene", () => {
  it("gates the state-dump debug control to development only", () => {
    const src = read("src/components/admin/chat/ChatContextDrawer.tsx");
    assert.match(src, /NODE_ENV === "development"/);
    const idx = src.indexOf("Verify via StateQuery");
    assert.ok(idx > 0);
    assert.match(
      src.slice(Math.max(0, idx - 400), idx),
      /NODE_ENV === "development"/,
    );
  });

  it("keeps one Live call trigger and opens external URLs safely", () => {
    const src = read("src/components/admin/chat/CommandChatV9.tsx");
    assert.equal((src.match(/<span>Live call<\/span>/g) ?? []).length, 0);
    assert.match(src, /Dictate message/);
    assert.match(src, /window\.open\([^)]*"noopener,noreferrer"/);
    assert.match(src, /eventType === "ui_command"/);
  });
});

describe("v15.1 command center", () => {
  it("loads react-grid-layout only in edit mode", () => {
    const main = read(
      "src/components/admin/command-center/AgenticCommandCenter.tsx",
    );
    assert.ok(!/from "react-grid-layout/.test(main));
    assert.match(main, /dynamic\(\(\) => import\("\.\/EditableGrid"\)/);
    assert.match(main, /grid grid-cols-12 gap-4/);
  });

  it("isolates the clock tick and caps WebGL cost", () => {
    const clock = read(
      "src/components/admin/command-center/LiveClockStrip.tsx",
    );
    assert.match(clock, /memo\(LiveClockStripImpl\)/);
    const globe = read("src/components/admin/brain/particle-globe.tsx");
    assert.match(globe, /maxDpr/);
    assert.match(globe, /document\.hidden/);
    assert.match(globe, /memo\(ParticleGlobeImpl\)/);
    const stage = read(
      "src/components/admin/command-center/CommandOrbStage.tsx",
    );
    assert.match(stage, /maxDpr=\{1\.5\}/);
    assert.match(stage, /particleCount=\{2200\}/);
  });

  it("wires seeded skill controls and routine pause", () => {
    const skills = read(
      "src/components/admin/command-center/widgets/SkillsDeckWidget.tsx",
    );
    assert.match(skills, /▶ Run/);
    assert.match(skills, /TESTING/);
    const routines = read(
      "src/components/admin/command-center/widgets/RoutinesBoardWidget.tsx",
    );
    assert.match(routines, /\/api\/admin\/schedules/);
  });
});

describe("v15.1 media deep links", () => {
  it("backend builds exact Spotify/YouTube search URLs", () => {
    const py = read("backend/app/browser/intent_router.py");
    assert.match(py, /https:\/\/open\.spotify\.com\/search\//);
    assert.match(py, /https:\/\/www\.youtube\.com\/results\?search_query=/);
  });
});
