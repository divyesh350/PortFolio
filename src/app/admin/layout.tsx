/**
 * @file layout.tsx
 * @description Root layout for `/admin/**` mounting Command Deck fonts (`Geist`, `Geist_Mono`,
 *              `Instrument_Serif`) with all design tokens centralized in `src/app/globals.css`.
 *
 * @dependencies
 * - src/lib/design/fonts: commandDeckFontClasses
 *
 * @usedBy
 * - Next.js App Router (/admin/*)
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { commandDeckFontClasses } from "@/lib/design/fonts";

export default function AdminRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <div className={commandDeckFontClasses}>{children}</div>;
}
