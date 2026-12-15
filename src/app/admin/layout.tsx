/**
 * @file layout.tsx
 * @description Root layout for `/admin/**` mounting Command Deck fonts (`Geist`,
 *              `Geist_Mono`, `Instrument_Serif`) and monochrome AdminShell.
 */

import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies, headers } from "next/headers";
import { jwtVerify } from "jose";

import {
  AdminShell,
  type AdminUserSummary,
} from "@/components/admin/admin-shell";
import { commandDeckFontClasses } from "@/lib/design/fonts";
import { resolveJarvisAppUrl } from "@/lib/host-urls";

export const metadata: Metadata = {
  title: "Portfolio Command Deck | Divyesh Bakaraniya",
};

async function readSessionUser(): Promise<AdminUserSummary | null> {
  const secret = process.env.AUTH_SECRET?.trim();
  const store = await cookies();
  const token =
    store.get("portfolio_admin_session")?.value ||
    store.get("__Host-jv_t")?.value;
  if (!token || !secret || secret.length < 32) {
    return null;
  }

  try {
    const { payload } = await jwtVerify(
      token,
      new TextEncoder().encode(secret),
      { algorithms: ["HS256"] },
    );
    const name = typeof payload.name === "string" ? payload.name : "Divyesh";
    const email = typeof payload.email === "string" ? payload.email : "";
    return { name, email };
  } catch {
    return null;
  }
}

async function AdminShellBoundary({ children }: { children: React.ReactNode }) {
  const reqHeaders = await headers();
  const host =
    reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";
  const jarvisUrl = resolveJarvisAppUrl(host, "/today");
  const user = await readSessionUser();

  return (
    <AdminShell jarvisUrl={jarvisUrl} user={user}>
      {children}
    </AdminShell>
  );
}

export default function AdminRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className={commandDeckFontClasses}>
      <Suspense
        fallback={
          <div className="admin-command-deck min-h-screen bg-cd-bg text-cd-text" />
        }
      >
        <AdminShellBoundary>{children}</AdminShellBoundary>
      </Suspense>
    </div>
  );
}
