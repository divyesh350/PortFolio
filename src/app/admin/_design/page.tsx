/**
 * @file page.tsx
 * @description Command Deck v9 Design System Specimen (`/admin/_design`, dev-only or
 *              authenticated inspection page) verifying typography, color contrast tokens,
 *              and shared UI primitives (`Button`, `Badge`, `StatStrip`, `ProgressLine`,
 *              `Checkbox`, `Toggle`, `Segmented`, `Tabs`, `Table`, `EmptyState`).
 *
 * @author Divyesh
 * @created 2026-12-02
 */

"use client";

import { useState } from "react";
import { Layers } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ProgressLine } from "@/components/ui/progress-line";
import { Segmented } from "@/components/ui/segmented";
import { StatStrip } from "@/components/ui/stat-strip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox, Toggle } from "@/components/ui/toggle";

export default function AdminDesignSpecimenPage() {
  const [checked, setChecked] = useState(false);
  const [toggleOn, setToggleOn] = useState(true);
  const [range, setRange] = useState<"today" | "7d" | "all">("7d");

  return (
    <div className="mx-auto max-w-4xl space-y-8 py-4">
      <header className="space-y-1 border-b border-(--cd-line) pb-5">
        <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-(--cd-faint)">
          Design System Specimen · v9
        </p>
        <h1 className="font-serif-editorial text-4xl tracking-tight text-(--cd-text)">
          Quiet precision, built for daily work.
        </h1>
        <p className="text-sm text-(--cd-muted)">
          Geist sans body · Geist Mono labels & tabular numerals · Instrument
          Serif display accent.
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-mono text-[11px] uppercase tracking-[0.08em] text-(--cd-faint)">
          Buttons & Badges
        </h2>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="primary">Primary Action</Button>
          <Button variant="default">Default</Button>
          <Button variant="signal">Signal</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="danger">Destructive</Button>
          <Button variant="ghost">Ghost</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Badge dot tone="ok">
            Healthy
          </Badge>
          <Badge dot tone="signal">
            Proposal
          </Badge>
          <Badge dot tone="bad">
            Rate Limited
          </Badge>
          <Badge tone="muted">24h Memory</Badge>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-mono text-[11px] uppercase tracking-[0.08em] text-(--cd-faint)">
          StatStrip & ProgressLine
        </h2>
        <StatStrip
          items={[
            {
              id: "s1",
              label: "Open tasks",
              value: 2,
              sublabel: "1 due today",
            },
            {
              id: "s2",
              label: "Habits today",
              value: "1/1",
              sublabel: "6d streak",
              tone: "ok",
            },
            {
              id: "s3",
              label: "Loan cleared",
              value: "23%",
              sublabel: "₹51,000 remaining",
              tone: "signal",
            },
            {
              id: "s4",
              label: "Services live",
              value: "7/7",
              sublabel: "0 errors in 1h",
            },
          ]}
        />
        <div className="space-y-2 rounded-xl border border-(--cd-line) bg-(--cd-surface) p-4">
          <div className="flex justify-between text-xs">
            <span>Loan Principal</span>
            <span className="font-mono tabular-nums text-(--cd-muted)">
              ₹15,000 / ₹66,000
            </span>
          </div>
          <ProgressLine value={23} tone="signal" />
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-(--cd-line) bg-(--cd-surface) p-4">
          <h2 className="font-mono text-[11px] uppercase tracking-[0.08em] text-(--cd-faint)">
            Controls
          </h2>
          <Checkbox
            checked={checked}
            onCheckedChange={setChecked}
            label="Complete design specimen verification"
          />
          <Toggle
            checked={toggleOn}
            onCheckedChange={setToggleOn}
            label="Write-safe model routing"
            description="Restricts writes to Gemini 4, GPT-OSS 120B, Mistral Small"
          />
          <Segmented
            options={[
              { value: "today", label: "Today" },
              { value: "7d", label: "7d" },
              { value: "all", label: "All" },
            ]}
            value={range}
            onValueChange={setRange}
          />
        </div>

        <Tabs defaultValue="table">
          <TabsList>
            <TabsTrigger value="table">Table</TabsTrigger>
            <TabsTrigger value="empty">Empty</TabsTrigger>
          </TabsList>
          <TabsContent value="table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Route</TableHead>
                  <TableHead>Latency</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>state-query</TableCell>
                  <TableCell>18ms</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>OpsAgent</TableCell>
                  <TableCell>1.4s</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </TabsContent>
          <TabsContent value="empty">
            <EmptyState
              icon={<Layers className="size-4" />}
              title="No queued proposals"
              description="Everything is clean and settled."
            />
          </TabsContent>
        </Tabs>
      </section>
    </div>
  );
}
