/**
 * @file fonts.ts
 * @description Command Deck font loaders (`Geist`, `Geist_Mono`, `Instrument_Serif`).
 *              Applied exclusively under `/admin/**` and JARVIS routes so public portfolio fonts remain untouched.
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
