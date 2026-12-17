/**
 * @file page-header.tsx
 * @description Standardized executive page header for all admin views.
 *              Displays monochrome Command Deck eyebrow, bold display title,
 *              description, and optional action buttons/badges.
 *
 * @responsibilities
 * - Enforce consistent title, subtitle, and eyebrow styling across all admin pages.
 * - Provide responsive action button slot for page-level toolbars.
 *
 * @dependencies
 * - None
 *
 * @usedBy
 * - src/app/admin/(dashboard)/*
 * - src/app/admin/login/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import React from "react";

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: React.ReactNode;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: PageHeaderProps) {
  return (
    <div className="mb-6 flex flex-col gap-4 border-b border-line pb-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        {eyebrow && (
          <p className="font-mono text-3xs font-bold tracking-eyebrow text-cd-muted uppercase">
            {eyebrow}
          </p>
        )}
        <h1 className="mt-0.5 font-display text-2xl font-black tracking-tight text-ink uppercase sm:text-3xl">
          {title}
        </h1>
        <p className="mt-1 max-w-2xl text-xs text-mute sm:text-sm">
          {description}
        </p>
      </div>

      {actions && (
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {actions}
        </div>
      )}
    </div>
  );
}
