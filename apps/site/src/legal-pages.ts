import type { MarkdownInstance } from "astro";
import { publishedPages } from "./legal-source";

const documents = import.meta.glob<MarkdownInstance<Record<string, unknown>>>("./legal/*.md", {
  eager: true,
});
export const legalPages = publishedPages(documents);
