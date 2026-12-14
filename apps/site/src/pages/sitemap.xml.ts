import type { APIRoute } from "astro";
import { checked, comparisons } from "../comparisons";

import { legalPages } from "../legal-pages";

const pages = [
  ...legalPages.map(({ slug }) => `/${slug}`),
  "/",
  "/pricing",
  "/self-host",
  "/alternatives",
  ...comparisons.filter((item) => !item.partial).map(({ slug }) => `/vs/${slug}`),
];
export const GET: APIRoute = ({ site }) =>
  new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((path) => `  <url><loc>${new URL(path, site)}</loc>${path.startsWith("/vs/") || path === "/alternatives" ? `<lastmod>${checked}</lastmod>` : ""}</url>`).join("\n")}
</urlset>`,
    { headers: { "Content-Type": "application/xml" } },
  );
