import { globSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

// Count all emitted chunks (including split imports) as an upper bound, plus inline home JS.
const home = readFileSync("dist/index.html", "utf8");
const inline = [...home.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  .filter(([, attrs, body]) => body && !attrs.includes("application/ld+json"))
  .map(([, , body]) => body)
  .join("\n");
const chunks = globSync("dist/**/*.js");
const bytes = chunks.reduce(
  (total, file) => total + gzipSync(readFileSync(file)).length,
  gzipSync(inline).length,
);
console.log(`Home JS (gzip upper bound): ${bytes} / 60000 bytes`);
if (bytes > 60000) throw new Error("Home JS budget exceeded");

// Cover even non-indexed pages, independent of the sitemap.
const rules = ["/index.html / 301"];
for (const file of globSync("**/*.html", { cwd: "dist" }).sort()) {
  if (file === "index.html" || file === "404.html") continue;
  const path = `/${file.slice(0, -5)}`;
  rules.push(`${path}/ ${path} 301`, `${path}.html ${path} 301`);
}
writeFileSync("dist/_redirects", `${rules.join("\n")}\n`);
