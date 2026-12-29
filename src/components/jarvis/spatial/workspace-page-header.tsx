"use client";

import type { ReactNode } from "react";
import { PageHeader as LegacyPageHeader } from "@/components/admin/page-header";
import { useIsSpatial } from "./use-is-spatial";

export function PageHeader(props: {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  const spatial = useIsSpatial();
  if (!spatial) return <LegacyPageHeader {...props} />;
  return (
    <div className="mb-7 flex min-w-0 flex-col gap-4 border-b border-jv-line pb-5 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-jv-ink sm:text-3xl">
          {props.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm/relaxed text-jv-muted">
          {props.description}
        </p>
      </div>
      {props.actions ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {props.actions}
        </div>
      ) : null}
    </div>
  );
}
