import { isValidDomainPattern, MAX_ALLOWED_DOMAINS } from "@overmark/shared/domains";

// Allowed-domain entries as people type them (dashboard design §5.4): a pasted address like
// `https://shop.example.com/pricing` becomes the entry `shop.example.com`; everything is then
// checked with the server's own rule (`isValidDomainPattern`).

export const DOMAIN_HELP =
  "shop.example.com allows https only; *.example.com allows its subdomains; localhost and 127.0.0.1 also allow http.";

export { MAX_ALLOWED_DOMAINS };

/**
 * The entry for what was typed: lower-cased, trailing path and slash dropped, `https://` dropped
 * when it adds nothing (the default), kept for http and for https on another port.
 */
export function domainEntryFrom(input: string): string | null {
  let text = input.trim().toLowerCase();
  if (text === "") return null;
  const scheme = /^(https?):\/\//.exec(text)?.[1] ?? null;
  if (scheme) text = text.slice(scheme.length + 3);
  text = text.replace(/[/?#].*$/, "");
  if (text === "") return null;
  // Without a scheme an entry means https (on its port); http must be spelled out.
  return scheme === "http" ? `http://${text}` : text.replace(/:443$/, "");
}

export type DomainCheck = { ok: true; entry: string } | { ok: false; message: string };

export function checkDomain(input: string, existing: readonly string[]): DomainCheck {
  const entry = domainEntryFrom(input);
  if (entry === null) return { ok: false, message: "Enter a host like shop.example.com." };
  if (!isValidDomainPattern(entry)) {
    return { ok: false, message: "Use a host like shop.example.com." };
  }
  if (existing.includes(entry))
    return { ok: false, message: "That domain is already in the list." };
  if (existing.length >= MAX_ALLOWED_DOMAINS) {
    return { ok: false, message: `Up to ${MAX_ALLOWED_DOMAINS} domains.` };
  }
  return { ok: true, entry };
}
