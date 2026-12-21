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
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
