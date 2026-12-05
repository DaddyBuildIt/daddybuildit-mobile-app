import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { connection } from "next/server";
import type { ReactNode } from "react";
import "./globals.css";

// Fonts are files in src/fonts (Baloo 2 and Nunito Sans, both under the SIL
// Open Font License, copied from the @fontsource packages). They are served
// from this site, so the build and the app never need the network.
const display = localFont({
  src: [
    { path: "../fonts/baloo-2-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "../fonts/baloo-2-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "../fonts/baloo-2-latin-800-normal.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-display-loaded",
  display: "swap",
});

const body = localFont({
  src: [
    { path: "../fonts/nunito-sans-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../fonts/nunito-sans-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "../fonts/nunito-sans-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "../fonts/nunito-sans-latin-800-normal.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-body-loaded",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "Benchbook", template: "%s | Benchbook" },
  description: "Pricing and job costing for small custom wood shops.",
  applicationName: "Benchbook",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  appleWebApp: { capable: true, title: "Benchbook", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7edda" },
    { media: "(prefers-color-scheme: dark)", color: "#1a0f04" },
  ],
};

/**
 * Every page is rendered for its own request, never built ahead: Next marks
 * its scripts with the nonce from that request's content policy (see
 * src/proxy.ts), and a page built ahead would have no nonce, so its scripts
 * would not run.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <a className="skip-link" href="#main">
          Skip to the page
        </a>
        {children}
      </body>
    </html>
  );
}
