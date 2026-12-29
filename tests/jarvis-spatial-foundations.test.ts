/**
 * @file jarvis-spatial-foundations.test.ts
 * @description Unit tests for Spatial shell mode resolution, AF-19 wall-clock
 *              elapsed & explicit status mapping, and AF-20 allowlisted block
 *              schema validation / unsafe URL rejection.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveOpaquePref,
  resolveShellMode,
  resolveThemePref,
} from "@/lib/jarvis/shell-mode";
import {
  linkedArtifactId,
  parseAdaptiveData,
  parseArtifactData,
} from "@/lib/jarvis/adaptive-data";
import { parseAdaptiveBlocks } from "@/lib/jarvis/response-blocks";
import { computeWallClockElapsedMs } from "@/components/jarvis/chat/execution-trace-panel";
import {
  DESKTOP_DPR_CAP,
  MOBILE_DPR_CAP,
  computeSafeDpr,
} from "@/components/jarvis/spatial/three/use-webgl-lifecycle";
import type { ToolCallEventDto } from "@/components/jarvis/types";

describe("Spatial shell-mode resolution", () => {
  it("prioritizes query param over cookie and env default", () => {
    assert.equal(resolveShellMode("spatial", "legacy", "legacy"), "spatial");
    assert.equal(resolveShellMode("legacy", "spatial", "spatial"), "legacy");
    assert.equal(resolveShellMode(null, "spatial", "legacy"), "spatial");
    assert.equal(resolveShellMode("invalid", null, "spatial"), "spatial");
    assert.equal(resolveShellMode(null, null, undefined), "legacy");
  });

  it("defaults theme preference to system and opaque mode to false", () => {
    assert.equal(resolveThemePref(undefined), "system");
    assert.equal(resolveThemePref("invalid"), "system");
    assert.equal(resolveThemePref("light"), "light");
    assert.equal(resolveThemePref("dark"), "dark");
    assert.equal(resolveOpaquePref("1"), true);
    assert.equal(resolveOpaquePref("true"), true);
    assert.equal(resolveOpaquePref("0"), false);
  });
});

describe("AF-19 wall-clock elapsed calculation", () => {
  const base: ToolCallEventDto = {
    id: "e1",
    runId: "r1",
    sequence: 1,
    eventType: "tool",
    regionId: "research",
    toolId: null,
    toolName: "search",
    orbitId: null,
    status: "succeeded",
    summary: "Step done",
    latencyMs: 1000,
    createdAt: "2026-12-29T10:00:00.000Z",
  };

  it("computes wall-clock span rather than summing parallel latencies", () => {
    const events: ToolCallEventDto[] = [
      base,
      {
        ...base,
        id: "e2",
        sequence: 2,
        latencyMs: 1000,
        createdAt: "2026-12-29T10:00:00.500Z",
      },
    ];
    // Sum of latencies would be 2000ms; actual wall-clock elapsed is 500ms.
    assert.equal(computeWallClockElapsedMs(events), 500);
  });

  it("returns null when timestamps are missing", () => {
    const events: ToolCallEventDto[] = [
      { ...base, createdAt: null },
      { ...base, id: "e2", sequence: 2, createdAt: null },
    ];
    assert.equal(computeWallClockElapsedMs(events), null);
  });
});

describe("AF-20 adaptive response block validation", () => {
  it("accepts valid allowlisted blocks", () => {
    const result = parseAdaptiveBlocks([
      { type: "prose", text: "Here are your tasks." },
      { type: "task_list", title: "Due today", dataRef: "scoped_result_19" },
      {
        type: "source_list",
        title: "Sources",
        items: [{ label: "Docs", url: "https://example.com/docs" }],
      },
    ]);
    assert.equal(result.length, 3);
    assert.equal(result[0]?.type, "prose");
    assert.equal(result[1]?.type, "task_list");
    assert.equal(result[2]?.type, "source_list");
  });

  it("falls back safely on unsafe javascript: URLs and unknown block types", () => {
    const result = parseAdaptiveBlocks([
      {
        type: "source_list",
        title: "Bad link",
        items: [{ label: "Click", url: "javascript:alert(1)" }],
      },
      { type: "raw_html_widget", title: "Untrusted" },
    ]);
    assert.equal(result[0]?.type, "unknown_fallback");
    assert.equal(result[1]?.type, "unknown_fallback");
  });
});

describe("FE-04 WebGL DPR cap policy", () => {
  it("caps DPR to 1.5 on mobile and 2.0 on desktop", () => {
    assert.equal(computeSafeDpr(390, 3), MOBILE_DPR_CAP);
    assert.equal(computeSafeDpr(390, 1.2), 1.2);
    assert.equal(computeSafeDpr(1440, 3), DESKTOP_DPR_CAP);
    assert.equal(computeSafeDpr(1440, 1.5), 1.5);
    assert.equal(computeSafeDpr(1440, Number.NaN), 1);
  });
});

describe("AF-20 scoped data resolver", () => {
  it("rejects URL backslashes, protocol-relative URLs and credentials", () => {
    for (const url of [
      "/\\evil.example",
      "//evil.example",
      "https://user:pass@example.com",
      "/\n/evil.example",
      "javascript:alert(1)",
    ]) {
      assert.equal(
        parseAdaptiveBlocks([
          {
            type: "source_list",
            title: "Source",
            items: [{ label: "Unsafe", url }],
          },
        ])[0]?.type,
        "unknown_fallback",
      );
    }
  });

  it("only resolves the artifact owned by the current message metadata", () => {
    assert.equal(linkedArtifactId("artifact:report_1", "report_1"), "report_1");
    assert.equal(linkedArtifactId("artifact:other", "report_1"), null);
    assert.equal(linkedArtifactId("artifact:../report_1", "../report_1"), null);
    assert.equal(linkedArtifactId("artifact:report_1"), null);
  });

  it("rejects nonfinite chart values, invalid pin locations and disjoint diagram edges", () => {
    assert.equal(
      parseAdaptiveData(
        { type: "chart", points: [{ label: "Bad", value: Infinity }] },
        "chart",
      ),
      null,
    );
    assert.equal(
      parseAdaptiveData(
        { type: "map", points: [{ label: "Bad", lat: 100, lng: 0 }] },
        "map",
      ),
      null,
    );
    assert.equal(
      parseAdaptiveData(
        {
          type: "architecture_diagram",
          nodes: [{ id: "a", label: "A" }],
          edges: [{ from: "a", to: "missing" }],
        },
        "architecture_diagram",
      ),
      null,
    );
  });

  it("accepts exact rectangular data, rejects wrong width/type and oversized JSON", () => {
    const raw = {
      type: "table",
      columns: ["Name", "Count"],
      rows: [
        ["A", 0],
        ["B", null],
      ],
    };
    assert.deepEqual(parseArtifactData(JSON.stringify(raw), "table"), raw);
    assert.equal(parseAdaptiveData(raw, "chart"), null);
    assert.equal(parseAdaptiveData({ ...raw, rows: [["A"]] }, "table"), null);
    assert.equal(parseArtifactData(" ".repeat(100001), "table"), null);
    assert.equal(parseArtifactData("not JSON", "table"), null);
  });
});
