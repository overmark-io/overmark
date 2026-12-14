import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { checkLegalSource } from "../src/legal-source.ts";

for (const file of globSync("src/legal/*.md")) checkLegalSource(file, readFileSync(file, "utf8"));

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

// _headers must ship. Inline script/style hashes change with every build, so fill them in here.
if (!existsSync("dist/_headers"))
  throw new Error("dist/_headers is missing (apps/site/public/_headers)");
const hash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const scripts = new Set();
const styles = new Set();
const attrs = new Set();
for (const file of globSync("**/*.html", { cwd: "dist" })) {
  const html = readFileSync(`dist/${file}`, "utf8");
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (body && !attributes.includes("application/ld+json")) scripts.add(hash(body));
  }
  for (const [, body] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g))
    styles.add(hash(body));
  for (const [, value] of html.matchAll(/\sstyle="([^"]*)"/g)) attrs.add(hash(value));
}
const headers = readFileSync("dist/_headers", "utf8")
  .replace("{{SCRIPT_HASHES}}", [...scripts].join(" "))
  .replace("{{STYLE_HASHES}}", [...styles].join(" "))
  .replace("{{ATTR_HASHES}}", [...attrs].join(" "));
if (headers.includes("{{")) throw new Error("Unfilled placeholder in dist/_headers");
writeFileSync("dist/_headers", headers);
