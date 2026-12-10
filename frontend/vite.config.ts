import { defineConfig } from "vite";

// The dashboard reads ../deployments/<network>.json (written by `just deploy`).
export default defineConfig({
  server: { port: 5173, fs: { allow: [".."] } },
});
