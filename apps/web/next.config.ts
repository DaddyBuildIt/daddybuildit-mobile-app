import type { NextConfig } from "next";

/**
 * Security headers on every response.
 *
 * The content policy lets Next run: its small startup scripts are inline, so
 * scripts allow 'unsafe-inline' for now (and 'unsafe-eval' in development
 * only). Moving to a per-request nonce is a later step, once screens are
 * rendered per person. Nothing loads from outside this site: fonts, images
 * and scripts are all our own.
 */
const isDev = process.env.NODE_ENV !== "production";

const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

/**
 * The customer's quote page and the public approve call carry a private link
 * token. On top of the headers above: send no Referer anywhere (so the token
 * never leaks to another site, the shop's payment page included), ask search
 * engines not to index or follow, and never cache. These come after the
 * headers above, so for these paths they replace the general Referrer-Policy.
 */
const PRIVATE_LINK_HEADERS = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "Cache-Control", value: "no-store" },
];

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
