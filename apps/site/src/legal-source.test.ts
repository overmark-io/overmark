import { expect, it } from "vitest";
import { checkLegalSource, publishedPages } from "./legal-source";

it("only publishes recognized documents that exist", () => {
  expect(publishedPages({})).toEqual([]);
  expect(
    publishedPages({ "./legal/terms.md": true, "./legal/notes.md": true }).map((p) => p.slug),
  ).toEqual(["terms"]);
});
it.each([
  "",
  "[TO CONFIRM]",
  "[DATE]",
  "Draft, coming soon",
  "[link](privacy.md)",
  "[link](../privacy.md#scope)",
  "[link](<./dpa.md>)",
])("rejects %s in legal documents", (text) => {
  expect(() => checkLegalSource("terms.md", text)).toThrow(/terms.md/);
});
it("accepts public routes", () => checkLegalSource("terms.md", "[Privacy](/privacy)"));
