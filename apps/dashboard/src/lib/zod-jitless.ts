import { z } from "zod";

// The CSP has no 'unsafe-eval' (SA8). zod probes `Function("")` when a schema is built unless
// `jitless` is set first, and the shared schemas are built as their module loads: so this module
// is imported before `@overmark/shared` wherever schemas are used (a side-effect import keeps
// its place when imports are sorted).
z.config({ jitless: true });
