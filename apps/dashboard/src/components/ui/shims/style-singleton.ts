import { useEffect } from "react";

// react-style-singleton without a <style> element: SA8's `style-src 'self'` blocks those, while
// constructable stylesheets are CSSOM and allowed. Same contract: the first add() installs the
// CSS, the last remove() takes it away. Aliased in vite.config.ts (restyle design §2.3).

const make = () => {
  let count = 0;
  let sheet: CSSStyleSheet | null = null;
  return {
    add(css: string) {
      if (count++ === 0) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
    },
    remove() {
      if (--count === 0 && sheet) {
        const s = sheet;
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== s);
        sheet = null;
      }
    },
  };
};

export const stylesheetSingleton = make;

export const styleHookSingleton = () => {
  const sheet = make();
  return (styles: string, isDynamic?: boolean) => {
    // biome-ignore lint/correctness/useExhaustiveDependencies: the library's contract: re-run only for dynamic styles.
    useEffect(() => {
      sheet.add(styles);
      return () => sheet.remove();
    }, [styles && isDynamic]);
  };
};

export const styleSingleton = () => {
  const useStyle = styleHookSingleton();
  return ({ styles, dynamic }: { styles: string; dynamic?: boolean }) => {
    useStyle(styles, dynamic);
    return null;
  };
};
