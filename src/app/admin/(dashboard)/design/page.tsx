/**
 * @file page.tsx
 * @description Dev-only Command Deck v9 Design System Specimen (`/admin/design`).
 *              Returns 404 in production builds.
 */

import { connection } from "next/server";
import { notFound } from "next/navigation";
import { DesignSpecimenView } from "@/components/admin/design-specimen-view";

export default async function AdminDesignSpecimenRoute() {
  await connection();
  if (process.env.NODE_ENV === "production") {
    notFound();
  }
  return <DesignSpecimenView />;
}
