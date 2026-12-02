/**
 * @file layout.tsx
 * @description Root layout for `/admin/**` mounting v9 fonts (`Geist`, `Geist_Mono`,
 *              `Instrument_Serif`) and `.admin-command-deck` design tokens strictly within
 *              the admin segment so the public portfolio stays isolated.
 *
 * @dependencies
 * - src/lib/design/fonts: commandDeckFontClasses
 * - src/lib/design/tokens.css
 *
 * @usedBy
 * - Next.js App Router (/admin/*)
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { commandDeckFontClasses } from "@/lib/design/fonts";
import "@/lib/design/tokens.css";

export default function AdminRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <div className={commandDeckFontClasses}>{children}</div>;
}
