/**
 * @file page-header.tsx
 * @description Standardized executive page header for all admin views.
 *              Displays Stark-aesthetic gold eyebrow, bold display title,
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
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-4 mb-6">
      <div>
        {eyebrow && (
          <p className="text-[10px] font-mono font-bold uppercase tracking-widest text-gold">
            {eyebrow}
          </p>
        )}
        <h1 className="font-display text-2xl sm:text-3xl font-black uppercase tracking-tight text-ink mt-0.5">
          {title}
        </h1>
        <p className="text-xs sm:text-sm text-mute mt-1 max-w-2xl">
          {description}
        </p>
      </div>

      {actions && (
        <div className="flex shrink-0 items-center gap-2.5">{actions}</div>
      )}
    </div>
  );
}
