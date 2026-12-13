import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The server serves the built SPA under a sub-path; set DASHBOARD_BASE (e.g. "/app/") to match.
// `pnpm dev` proxies the API and widget routes to DASHBOARD_API (the demo instance by default),
// which trusts http://localhost:5173 in NODE_ENV=development (dashboard design §11.1).
const api = process.env.DASHBOARD_API ?? "http://localhost:3210";
const proxy = { target: api, changeOrigin: false, cookieDomainRewrite: "localhost" };

export default defineConfig({
  base: process.env.DASHBOARD_BASE ?? "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      // SA8: no <style> elements. react-remove-scroll's dependency writes one per modal; this
      // writes a constructable stylesheet instead (restyle design §2.3).
      {
        find: /^react-style-singleton$/,
        replacement: fileURLToPath(
          new URL("./src/components/ui/shims/style-singleton.ts", import.meta.url),
        ),
      },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": proxy, "/w.js": proxy, "/w/": proxy, "/widget/": proxy },
  },
  build: {
    target: ["chrome114", "edge114", "firefox125", "safari17"],
    // No inline scripts or styles anywhere: the CSP has no 'unsafe-inline' (SA8).
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    manifest: true,
    rolldownOptions: {
      output: {
        // zod only in lazily loaded chunks, shared through one vendor chunk (§2.4).
        codeSplitting: { groups: [{ name: "vendor-zod", test: /node_modules[\\/]zod/ }] },
      },
    },
  },
});
