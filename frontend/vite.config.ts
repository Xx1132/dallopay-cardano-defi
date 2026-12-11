import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The dashboard reads ../deployments/<network>.json (written by `just deploy`).
// Koios does not answer cross-origin browser requests, so the dev server
// relays chain reads: /api/koios/<network>/… and /api/blockfrost/<network>/…
// go straight to the provider (with the key the page sends, nothing else).
const networks = ["preprod", "preview", "mainnet"];
const proxy: Record<string, object> = {};
for (const n of networks) {
  proxy[`/api/koios/${n}`] = {
    target: `https://${n === "mainnet" ? "api" : n}.koios.rest`,
    changeOrigin: true,
    rewrite: (p: string) => p.replace(`/api/koios/${n}`, "/api/v1"),
  };
  proxy[`/api/blockfrost/${n}`] = {
    target: `https://cardano-${n}.blockfrost.io`,
    changeOrigin: true,
    rewrite: (p: string) => p.replace(`/api/blockfrost/${n}`, "/api/v0"),
  };
}

export default defineConfig({
  // Mesh (CIP-30 transaction building) expects Buffer and friends.
  plugins: [nodePolyfills({ include: ["buffer", "process", "util", "stream", "events", "crypto"], globals: { Buffer: true, process: true } })],
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  server: { port: 5173, fs: { allow: [".."] }, proxy },
  preview: { port: 4173, proxy },
});
