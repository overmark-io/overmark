import { installHooks } from "../capture/hooks";
import { browserSupported, builtInsSane } from "../core/sanity";
import * as S from "../core/strings";
import type { LoaderContext } from "../loader/context";
import css from "../ui/styles/index.css?inline";
import { createPart } from "./part";
import { startApp } from "./start";

// The bundle's entry (widget design §1.3, §3.3): sanity first, then the loader's context, then
// the app. Part B (`app/part.tsx`) adds pick mode, the panel, pins, threads and the inbox.

(() => {
  if (!builtInsSane()) {
    console.warn(S.warnBuiltIns);
    return;
  }
  if (!browserSupported()) {
    console.warn(S.warnBrowser);
    return;
  }
  const script = document.currentScript as (HTMLScriptElement & { __om?: LoaderContext }) | null;
  const ctx = script?.__om;
  if (ctx?.v !== 1) {
    console.warn("Overmark: load the widget with its script tag (w.js), not app.*.js directly.");
    return;
  }
  installHooks(window, ctx);
  const app = startApp({ ctx, css, part: createPart, version: __OM_VERSION__ });
  ctx.ready({ trigger: app.trigger, close: app.close });
  for (const intent of ctx.intents.splice(0)) app.trigger(intent);
})();
