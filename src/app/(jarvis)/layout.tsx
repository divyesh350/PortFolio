/**
 * @file layout.tsx
 * @description Root layout for JARVIS Platform (`jarvis.mezudion.com`).
 */

import { Metadata } from "next";

export const metadata: Metadata = {
  title: "JARVIS Platform",
  description: "Personal AI Assistant Platform",
};

export default function JarvisRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <head>
        <link rel="icon" href="/favicon.ico" sizes="any" />
      </head>
      <body className="min-h-screen bg-gray-950 text-gray-100 antialiased">
        {children}
      </body>
    </html>
  );
}
