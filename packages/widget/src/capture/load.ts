import type { CaptureModule } from "./types";

// The capture chunk, `capture.<hash>.mjs` (screenshots design §4.1): imported once, from the
// instance that served the bundle. A failed import is forgotten, so the next use tries again.

let loading: Promise<CaptureModule> | undefined;

export const loadCapture = (base: string): Promise<CaptureModule> =>
  (loading ??= import(/* @vite-ignore */ `${base}/w/${__OM_CAPTURE__}`).catch((e) => {
    loading = undefined;
    throw e;
  }));
