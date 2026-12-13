// Images for a capture without a single network request (screenshots design §4.5): the library
// asks `fetchFn` for every image URL, and this always answers, so it never fetches. Loaded
// `<img>`s are copied from the page; same-origin CSS images are decoded under the page's own
// `img-src`; everything else becomes a grey pixel.

/** 1 × 1 `#d9dbde`. */
export const GREY_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAANnb3gAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==";

function draw(img: HTMLImageElement, doc: Document): string | null {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return null;
  const c = doc.createElement("canvas");
  c.width = w;
  c.height = h;
  try {
    c.getContext("2d")?.drawImage(img, 0, 0);
    return c.toDataURL();
  } catch {
    // Tainted: a cross-origin image loaded without CORS.
    return null;
  }
}

export function createFetchFn(doc: Document, deadline: number) {
  const cache = new Map<string, Promise<string>>();
  const fromPage = (url: string) => {
    for (const img of doc.images) {
      if (img.complete && (img.currentSrc || img.src) === url) {
        const d = draw(img, doc);
        if (d) return d;
      }
    }
    return null;
  };
  const decode = (url: string) =>
    new Promise<string>((resolve) => {
      const img = new Image();
      const timer = setTimeout(() => resolve(GREY_PIXEL), Math.max(0, deadline - Date.now()));
      img.onload = () => {
        clearTimeout(timer);
        resolve(draw(img, doc) ?? GREY_PIXEL);
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(GREY_PIXEL);
      };
      img.src = url;
    });
  return (url: string): Promise<string> => {
    let hit = cache.get(url);
    if (!hit) {
      let same = false;
      try {
        same = new URL(url, doc.baseURI).origin === doc.defaultView?.location.origin;
      } catch {}
      const d = fromPage(url);
      hit = Promise.resolve(d ?? (same ? decode(url) : GREY_PIXEL));
      cache.set(url, hit);
    }
    return hit;
  };
}
