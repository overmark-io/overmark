import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://overmark.io",
  output: "static",
  trailingSlash: "never",
  build: { format: "file" },
  devToolbar: { enabled: false },
});
