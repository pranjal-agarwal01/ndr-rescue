import type { Metadata, Viewport } from "next";
import { Anek_Devanagari, Anek_Latin, Anek_Tamil } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

// Anek is one type family drawn for Latin, Devanagari and Tamil together, so English,
// Hindi and Tamil messages sit next to each other at the same weight and rhythm.
const latin = Anek_Latin({ subsets: ["latin"], variable: "--font-latin", axes: ["wdth"], display: "swap" });
const deva = Anek_Devanagari({ subsets: ["devanagari"], variable: "--font-deva", axes: ["wdth"], display: "swap" });
const tamil = Anek_Tamil({ subsets: ["tamil"], variable: "--font-tamil", axes: ["wdth"], display: "swap" });

export const metadata: Metadata = {
  title: { default: "NDR Rescue", template: "%s | NDR Rescue" },
  description: "Dellivery NDR Rescue: an agent that saves failed deliveries on chat and writes the outcome back to the TMS.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#10292c" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${latin.variable} ${deva.variable} ${tamil.variable}`}>
      <body>{children}</body>
    </html>
  );
}
