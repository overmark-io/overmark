/** Set by `build.ts`: the package version (or OVERMARK_BUILD_VERSION). */
declare const __OM_VERSION__: string;
/** Set by `build.ts` in the loader only: the bundle's file name, `app.<hash>.js`. */
declare const __OM_APP__: string;
/** Set by `build.ts` in the bundle: the capture chunk's file name, `capture.<hash>.mjs`. */
declare const __OM_CAPTURE__: string;

declare module "*.css?inline" {
  const css: string;
  export default css;
}
