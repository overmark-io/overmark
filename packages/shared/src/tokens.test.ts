import { describe, expect, it } from "vitest";
import {
  dashboardCss,
  motion,
  palette,
  shape,
  WIDGET_MAP,
  WIDGET_PIN_MAP,
  widgetCss,
} from "./tokens";

// Restyle design §12: the dashboard's and the widget's colours come from tokens.ts. That the
// committed generated files are exactly what it produces is checked beside each of them
// (apps/dashboard/src/styles/theme.test.ts, packages/widget/src/ui/styles/tokens.test.ts).

describe("token generation", () => {
  it("the dashboard's file has the three theme blocks", () => {
    const css = dashboardCss();
    expect(css).toContain(":root {");
    expect(css).toContain(':root:not([data-theme="light"])');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain(`--primary: ${palette.light.primary};`);
    expect(css).toContain(`--primary: ${palette.dark.primary};`);
  });

  it("light and dark name the same tokens", () => {
    expect(Object.keys(palette.dark)).toEqual(Object.keys(palette.light));
  });

  it("the widget's unread, status and accent values are the dashboard's", () => {
    const css = widgetCss();
    for (const [name, src] of WIDGET_MAP) {
      expect(css).toContain(`--om-${name}: ${palette.light[src]};`);
      expect(css).toContain(`--om-${name}: ${palette.dark[src]};`);
    }
    const map = new Map(WIDGET_MAP);
    expect(map.get("unread")).toBe("unread");
    expect(map.get("accent")).toBe("primary");
    // Open is orange, as the pins: never the ink primary, never the blue brand.
    expect(map.get("status-open")).toBe("statusOpen");
    expect(map.get("status-progress")).toBe("statusProgress");
    expect(map.get("status-resolved")).toBe("statusResolved");
  });

  it("pins keep the light palette in both themes (they sit on the page, not on a surface)", () => {
    const css = widgetCss();
    const darkPart = css.slice(css.indexOf("@media"));
    for (const [name, src] of WIDGET_PIN_MAP) {
      expect(css).toContain(`--om-${name}: ${palette.light[src]};`);
      expect(darkPart).not.toContain(`--om-${name}:`);
    }
    expect(new Map(WIDGET_PIN_MAP).get("pin-unread")).toBe("unread");
    expect(new Map(WIDGET_PIN_MAP).get("pin-open")).toBe("statusOpen");
    // Open pins and glyphs take their numbers in ink, the light foreground (theme.test.ts).
    expect(new Map(WIDGET_PIN_MAP).get("pin-ink")).toBe("foreground");
  });
});

describe("shape and motion", () => {
  it("are declared once, in the dashboard's light block only", () => {
    const css = dashboardCss();
    const lightBlock = css.slice(0, css.indexOf("@media"));
    for (const [k, v] of Object.entries(shape)) {
      expect(lightBlock).toContain(`--shape-${k}: ${v};`);
      expect(css.split(`--shape-${k}:`).length).toBe(2);
    }
    for (const [k, v] of Object.entries(motion)) expect(lightBlock).toContain(`--${k}: ${v};`);
  });

  it("the widget's file carries colours and shadows only", () => {
    expect(widgetCss()).not.toMatch(/--om-(shape|ease|dur)/);
  });
});
