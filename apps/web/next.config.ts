import type { NextConfig } from "next";
import { PRIVATE_LINK_HEADERS, securityHeaders } from "./src/lib/security-headers";

/**
 * Security headers on every answer (see src/lib/security-headers.ts). The
 * content policy here allows no inline script at all; every page gets its own
 * policy with a fresh nonce from the proxy (src/proxy.ts), which replaces this
 * one. Nothing loads from outside this site: fonts, images and scripts are all
 * our own.
 */
const isDev = process.env.NODE_ENV !== "production";
const SECURITY_HEADERS = securityHeaders(isDev);

/**
 * The service worker file and the timer page it keeps must always be asked
 * about again (no-cache means "check with the server before using a stored
 * copy"). Without this a phone could keep an old worker or an old timer page
 * after a release. Nothing else about them is loosened: they also get every
 * security header above, and the content policy already says worker-src 'self'.
 */
const REVALIDATE_HEADERS = [{ key: "Cache-Control", value: "no-cache" }];

const nextConfig: NextConfig = {
  // Packages built in this repository. Next compiles them with the app.
  transpilePackages: ["@benchbook/engine", "@benchbook/db"],
  // PGlite is Postgres compiled to WebAssembly, with data files it loads at
  // run time: Node loads it as it is, rather than Next bundling it. (pg is on
  // Next's own list of such packages already.)
  serverExternalPackages: ["@electric-sql/pglite"],
  turbopack: {
    rules: {
      // packages/db finds its SQL folder in a way Turbopack cannot bundle; see the loader.
      "*.ts": {
        condition: { path: /packages\/db\/src\/migrate\.ts$/ },
        loaders: ["./scripts/db-migrations-loader.mjs"],
      },
    },
  },
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/sw.js", headers: REVALIDATE_HEADERS },
      { source: "/timer", headers: REVALIDATE_HEADERS },
      { source: "/q/:path*", headers: PRIVATE_LINK_HEADERS },
      { source: "/api/v1/public/:path*", headers: PRIVATE_LINK_HEADERS },
    ];
  },
};

export default nextConfig;
