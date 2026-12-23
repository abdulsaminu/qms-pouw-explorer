import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Providers } from "./providers";
import { Shell, THEME_SCRIPT } from "@/components/shell/Shell";

export const metadata: Metadata = {
  title: { default: "QMS PoUW Explorer", template: "%s · QMS PoUW Explorer" },
  description: "Independent Proof-of-Useful-Work explorer for QMS Network Testnet 2. Not affiliated with QMS Network.",
  robots: process.env.NEXT_PUBLIC_QMS_NETWORK === "standin" ? { index: false, follow: false } : undefined,
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0B0E12" },
    { media: "(prefers-color-scheme: light)", color: "#F6F7F9" },
  ],
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <body>
        {/*
          Theme before first paint. Kept out of a hand-written <head>: React 19 hydration of custom
          <head> children was the source of the intermittent #418 (live finding 3). A parser-blocking
          inline script as the first body child still runs before anything is painted.
        */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
