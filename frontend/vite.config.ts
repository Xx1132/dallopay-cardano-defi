import { readFile } from "node:fs/promises";
import { defineConfig, type Plugin } from "vite";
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

// /api/agent-pay: the same handler the hosted Pages Function serves
// (functions/api/agent-pay.ts), so `just frontend` runs the agent rail locally.
const agentPay: Plugin = {
  name: "dallopay-agent-pay",
  configureServer(server) {
    server.middlewares.use("/api/agent-pay", async (req, res) => {
      const { handleAgentPay } = await server.ssrLoadModule("/src/agent-pay-handler.ts");
      const record = JSON.parse(await readFile(new URL("../deployments/preprod.json", import.meta.url), "utf8"));
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const request = new Request(`http://localhost${req.originalUrl ?? "/api/agent-pay"}`, {
        method: req.method,
        headers: { "content-type": String(req.headers["content-type"] ?? "application/json") },
        body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
      });
      const answer: Response = await handleAgentPay(request, record);
      res.statusCode = answer.status;
      answer.headers.forEach((v, k) => res.setHeader(k, v));
      res.end(await answer.text());
    });
  },
};

export default defineConfig({
  // Mesh (CIP-30 transaction building) expects Buffer and friends.
  plugins: [agentPay, nodePolyfills({ include: ["buffer", "process", "util", "stream", "events", "crypto"], globals: { Buffer: true, process: true } })],
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  server: { port: 5173, fs: { allow: [".."] }, proxy },
  preview: { port: 4173, proxy },
});
