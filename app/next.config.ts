import path from "node:path";
import type { NextConfig } from "next";

// On Vercel the app builds from app/ but loads the linked SDK from ../sdk at runtime
// (serverExternalPackages), so tracing must start at the repo root to ship those files. Locally the
// root stays app/: from the repo root, dev mode would watch target/ and the local validator ledger.
const root = process.env.VERCEL ? path.join(process.cwd(), "..") : path.join(process.cwd());

const nextConfig: NextConfig = {
  // NEXT_DIST_DIR builds a second copy (e.g. a preview on another port) without touching the
  // .next folder a running server is using.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  ...(process.env.VERCEL ? { outputFileTracingRoot: root } : {}),
  cacheComponents: true,
  partialPrefetching: true,
  // Route handlers load the Drift SDK with Node's require instead of bundling it, the same way
  // scripts/ runs it. (The Pyth packages stay bundled: loaded natively, their ESM build imports
  // jito-ts paths without extensions, which Node's ESM resolver rejects.)
  serverExternalPackages: ["@drift-labs/sdk"],
  turbopack: {
    // Pin the root to app/: auto-detection picks the repo root (Drift's yarn.lock), and dev mode
    // would then watch target/ and the local validator ledger.
    root,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
    resolveAlias: {
      // SDK dependencies import fs for Node-only helpers (keypair files, Anchor workspaces).
      // Turbopack, unlike webpack, doesn't stub Node built-ins for the browser.
      fs: { browser: "./src/lib/browser-stubs/empty.js" },
      // Note: the linked SDK keeps its own copy of @solana/web3.js 1.98.0 in ../sdk/node_modules
      // and aliases don't redirect it, so the browser bundle carries two identical copies. The
      // SDK's transaction checks are duck-typed (sdk/src/tx/utils.ts), so they interoperate.
    },
  },
  experimental: {
    // @drift-labs/sdk is `link:../sdk`. Let Turbopack follow that symlink out of the project.
    turbopackAdditionalRoots: {
      driftSdk: { path: "../sdk" },
    },
  },
};

export default nextConfig;
