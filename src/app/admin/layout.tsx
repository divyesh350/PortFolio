/**
 * @file layout.tsx
 * @description Root layout for `/admin/**` - Portfolio Admin CMS.
 */

import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Portfolio Admin | Divyesh Bakaraniya",
};

export default function AdminRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
