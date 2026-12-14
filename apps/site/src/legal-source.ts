const pages = [
  { slug: "terms", title: "Terms of service", label: "Terms" },
  { slug: "privacy", title: "Privacy policy", label: "Privacy" },
  { slug: "dpa", title: "Data processing agreement", label: "DPA" },
  { slug: "subprocessors", title: "Sub-processors", label: "Sub-processors" },
];

export function publishedPages<T>(documents: Record<string, T>) {
  return pages.flatMap((page) => {
    const document = documents[`./legal/${page.slug}.md`];
    return document ? [{ ...page, document }] : [];
  });
}

export function checkLegalSource(file: string, source: string) {
  if (
    !source.trim() ||
    /\[TO|\[DATE\]|Draft,|\]\(\s*<?(?![a-z]+:|\/\/)[^\s)]*\.md(?=[?#>\s)])/i.test(source)
  )
    throw new Error(`${file}: empty legal text, draft marker or relative Markdown link`);
}
