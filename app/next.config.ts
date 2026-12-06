import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Route handlers load the Drift and Pyth SDKs with Node's require instead of bundling them,
  // the same way scripts/ runs them. They are Node-only and large.
  serverExternalPackages: [
    "@drift-labs/sdk",
    "@pythnetwork/pyth-solana-receiver",
    "@pythnetwork/solana-utils",
    "@pythnetwork/hermes-client",
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
    resolveAlias: {
      // The linked SDK (../sdk) has its own node_modules. Give the browser bundle a single copy
      // of web3.js and Anchor; the SDK pins the same versions (web3.js 1.98.0, Anchor 0.29.0).
      "@solana/web3.js": "./node_modules/@solana/web3.js",
      "@coral-xyz/anchor": "./node_modules/@coral-xyz/anchor",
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
