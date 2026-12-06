import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Route handlers load the Drift and Pyth SDKs with Node's require instead of bundling them,
  // the same way scripts/ runs them. They are Node-only and large.
  // Anchor too: its ESM build omits the Node-only Wallet the price route signs with.
  serverExternalPackages: [
    "@coral-xyz/anchor",
    "@drift-labs/sdk",
    "@pythnetwork/pyth-solana-receiver",
    "@pythnetwork/solana-utils",
    "@pythnetwork/hermes-client",
  ],
  turbopack: {
    // Pin the root to app/: auto-detection picks the repo root (Drift's yarn.lock), and dev mode
    // would then watch target/ and the local validator ledger.
    root: path.join(process.cwd()),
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
