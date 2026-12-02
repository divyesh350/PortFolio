/**
 * @file fonts.ts
 * @description Command Deck v9 font loaders (`Geist`, `Geist_Mono`, `Instrument_Serif`).
 *              Applied exclusively under `/admin/**` so public portfolio fonts remain untouched.
 *
 * @responsibilities
 * - Load Geist sans, Geist Mono, and Instrument Serif via `next/font/google`.
 * - Export CSS custom property class string (`commandDeckFontClasses`).
 *
 * @dependencies
 * - next/font/google
 *
 * @usedBy
 * - src/app/admin/layout.tsx
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";

export const geistSans = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
  display: "swap",
});

export const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
  display: "swap",
});

export const instrumentSerif = Instrument_Serif({
  weight: "400",
  style: ["normal", "italic"],
  subsets: ["latin"],
  variable: "--font-instrument-serif",
  display: "swap",
});

export const commandDeckFontClasses = `${geistSans.variable} ${geistMono.variable} ${instrumentSerif.variable}`;
