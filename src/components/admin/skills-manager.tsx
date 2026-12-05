"use client";

import { useEffect, useState } from "react";

import { MarqueePreview } from "@/components/admin/marquee-preview";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiFetchJson } from "@/lib/http/api-client";
import type { SkillMarqueeToken } from "@/types/portfolio";

interface SkillGroupRow {
  id: string;
  title: string;
  items: string[];
  isPublished: boolean;
  sortOrder: number;
}

interface MarqueeRow {
  id: string;
  direction: string;
  shiftPercent: number;
  items: SkillMarqueeToken[];
  isPublished: boolean;
  sortOrder: number;
}

export function SkillsManager() {
  const [groups, setGroups] = useState<SkillGroupRow[]>([]);
  const [rows, setRows] = useState<MarqueeRow[]>([]);
  const [groupTitle, setGroupTitle] = useState("");
  const [groupItems, setGroupItems] = useState("");
  const [rowDirection, setRowDirection] = useState<"left" | "right">("left");
  const [rowShift, setRowShift] = useState(16);
  const [rowTokens, setRowTokens] = useState("Next.js|0, NestJS|1");

  async function load() {
    const [groupRows, marqueeRows] = await Promise.all([
      apiFetchJson<SkillGroupRow[]>("/api/admin/skills/groups").catch(
        () => null,
      ),
      apiFetchJson<MarqueeRow[]>("/api/admin/skills/marquee").catch(() => null),
    ]);
    if (groupRows) setGroups(groupRows);
    if (marqueeRows) setRows(marqueeRows);
  }

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      apiFetchJson<SkillGroupRow[]>("/api/admin/skills/groups", {
        signal: controller.signal,
      }).catch(() => null),
      apiFetchJson<MarqueeRow[]>("/api/admin/skills/marquee", {
        signal: controller.signal,
      }).catch(() => null),
    ]).then(([groupRows, marqueeRows]) => {
      if (controller.signal.aborted) return;
      if (groupRows) setGroups(groupRows);
      if (marqueeRows) setRows(marqueeRows);
    });
    return () => controller.abort();
  }, []);

  function parseTokens(value: string): SkillMarqueeToken[] {
    return value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [label, outlined] = part.split("|");
        return {
          label: label?.trim() ?? "",
          outlined: outlined?.trim() === "1",
        };
      })
      .filter((token) => token.label.length > 0);
  }

  async function createGroup() {
    await fetch("/api/admin/skills/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: groupTitle,
        items: groupItems
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
        isPublished: true,
      }),
    });
    setGroupTitle("");
    setGroupItems("");
    await load();
  }

  async function createRow() {
    const items = parseTokens(rowTokens);
    await fetch("/api/admin/skills/marquee", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        direction: rowDirection,
        shiftPercent: rowShift,
        items,
        isPublished: true,
      }),
    });
    await load();
  }

  async function deleteGroup(id: string) {
    await fetch(`/api/admin/skills/groups/${id}`, { method: "DELETE" });
    await load();
  }

  async function deleteRow(id: string) {
    await fetch(`/api/admin/skills/marquee/${id}`, { method: "DELETE" });
    await load();
  }

  return (
    <Tabs defaultValue="groups">
      <TabsList>
        <TabsTrigger value="groups">Skill groups</TabsTrigger>
        <TabsTrigger value="marquee">Marquee rows</TabsTrigger>
      </TabsList>

      <TabsContent value="groups">
        <div className="mb-6 grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface/60 p-4 sm:grid-cols-2">
          <Input
            placeholder="Group title"
            value={groupTitle}
            onChange={(event) => setGroupTitle(event.target.value)}
          />
          <Input
            placeholder="Items (comma-separated)"
            value={groupItems}
            onChange={(event) => setGroupItems(event.target.value)}
          />
          <Button
            type="button"
            variant="primary"
            className="w-full sm:col-span-2 sm:w-auto"
            onClick={() => void createGroup()}
          >
            Add group
          </Button>
        </div>
        <div className="space-y-3">
          {groups.length === 0 ? (
            <div className="rounded-lg border border-line bg-surface/30 p-8 text-center">
              <p className="text-sm text-mute">
                No skill groups configured yet.
              </p>
            </div>
          ) : (
            groups.map((group) => (
              <article
                key={group.id}
                className="rounded-lg border border-line p-4"
              >
                <h3 className="font-display text-lg font-bold text-ink">
                  {group.title}
                </h3>
                <p className="mt-1 text-sm text-ink-body">
                  {group.items.join(", ")}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  className="mt-3"
                  onClick={() => void deleteGroup(group.id)}
                >
                  Delete
                </Button>
              </article>
            ))
          )}
        </div>
      </TabsContent>

      <TabsContent value="marquee">
        <div className="mb-6 grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface/60 p-4 sm:grid-cols-2">
          <div className="flex gap-2 sm:col-span-2">
            <Button
              type="button"
              size="sm"
              variant={rowDirection === "left" ? "primary" : "default"}
              onClick={() => setRowDirection("left")}
            >
              Left
            </Button>
            <Button
              type="button"
              size="sm"
              variant={rowDirection === "right" ? "primary" : "default"}
              onClick={() => setRowDirection("right")}
            >
              Right
            </Button>
          </div>
          <Input
            type="number"
            min={1}
            max={100}
            value={rowShift}
            onChange={(event) => setRowShift(Number(event.target.value))}
            placeholder="Shift percent"
          />
          <Input
            value={rowTokens}
            onChange={(event) => setRowTokens(event.target.value)}
            placeholder="Tokens: Label|0, Label|1 (1 = outlined)"
          />
          <div className="sm:col-span-2">
            <MarqueePreview items={parseTokens(rowTokens)} />
          </div>
          <Button
            type="button"
            variant="primary"
            className="w-full sm:col-span-2 sm:w-auto"
            onClick={() => void createRow()}
          >
            Add marquee row
          </Button>
        </div>
        <div className="space-y-3">
          {rows.length === 0 ? (
            <div className="rounded-lg border border-line bg-surface/30 p-8 text-center">
              <p className="text-sm text-mute">
                No marquee ribbon rows configured yet.
              </p>
            </div>
          ) : (
            rows.map((row) => (
              <article
                key={row.id}
                className="rounded-lg border border-line p-4"
              >
                <MarqueePreview items={row.items} />
                <p className="mt-2 text-xs text-mute">
                  Direction: {row.direction} · Shift: {row.shiftPercent}%
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  className="mt-3"
                  onClick={() => void deleteRow(row.id)}
                >
                  Delete
                </Button>
              </article>
            ))
          )}
        </div>
      </TabsContent>
    </Tabs>
  );
}
