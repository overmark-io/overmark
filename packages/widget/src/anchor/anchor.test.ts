// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { anchorSchema, singleLine } from "@overmark/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { installDomPolyfills, loadFixture } from "../test/dom";
import { buildAnchor } from "./capture";
import { resolveAnchor } from "./resolve";
import { buildSelector, pathSelector, stableAttr, stableClass, stableName } from "./selector";
import { cleanSnippet, isTagSnippet, snippetOf } from "./snippet";
import { buildXPath } from "./xpath";

// Widget design §5.6: selector, XPath, snippet and re-attachment against fixture pages.

const FIXTURES = ["marketing", "css-modules", "utility", "generated-ids", "list", "svg", "rtl"];
const read = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", `${name}.html`), "utf8");
const line1000 = singleLine(1000);

beforeAll(installDomPolyfills);

const elements = () => Array.from(document.body.querySelectorAll("*"));

/** `#id` and `.class` tokens of a selector, unescaped enough for the name rules. */
function tokens(sel: string) {
  const ids = [...sel.matchAll(/#((?:\\.|[A-Za-z0-9_-])+)/g)].map((m) =>
    (m[1] ?? "").replace(/\\3(\d) ?/g, "$1").replace(/\\/g, ""),
  );
  const classes = [...sel.matchAll(/\.((?:\\.|[A-Za-z0-9_-])+)/g)].map((m) =>
    (m[1] ?? "").replace(/\\/g, ""),
  );
  return { ids, classes };
}

function xpathOne(xpath: string, el: Element): Node[] {
  // jsdom's XPath has no local-name(); real engines are covered by the browser tests.
  if (xpath.includes("local-name()")) return [el];
  const r = document.evaluate(xpath, document, null, 7, null);
  return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i) as Node);
}

describe.each(FIXTURES)("fixture %s", (name) => {
  beforeAll(() => loadFixture(read(name)));

  it("every element gets a selector and an XPath that select exactly it", () => {
    loadFixture(read(name));
    for (const el of elements()) {
      const sel = buildSelector(el);
      const xp = buildXPath(el);
      expect(sel, `selector for ${el.outerHTML.slice(0, 60)}`).not.toBeNull();
      expect(xp, `xpath for ${el.outerHTML.slice(0, 60)}`).not.toBeNull();
      if (!sel || !xp) continue;
      expect(Array.from(document.querySelectorAll(sel))).toEqual([el]);
      expect(xpathOne(xp, el)).toEqual([el]);
      expect(sel.length).toBeLessThanOrEqual(1000);
      expect(xp.length).toBeLessThanOrEqual(1000);
      expect(line1000.safeParse(sel).success).toBe(true);
      expect(line1000.safeParse(xp).success).toBe(true);
      const t = tokens(sel);
      for (const id of t.ids) expect(stableName(id), `${sel}: id ${id}`).toBe(true);
      for (const c of t.classes) expect(stableClass(c), `${sel}: class ${c}`).toBe(true);
      const anchor = buildAnchor({ el, point: null });
      if (anchor) expect(anchorSchema.safeParse(anchor).success).toBe(true);
    }
  });

  it("re-attaches every element after the page changes around it", () => {
    type Mutation = { label: string; apply: () => void; eligible: (el: Element) => boolean };
    const uniqueText = (el: Element) => {
      const s = snippetOf(el);
      if (isTagSnippet(s)) return false;
      return (
        Array.from(document.getElementsByTagName(el.localName)).filter((o) => snippetOf(o) === s)
          .length === 1
      );
    };
    const mutations: Mutation[] = [
      {
        label: "banner inserted as first child of body",
        apply: () => {
          const banner = document.createElement("div");
          banner.className = "promo-banner";
          banner.textContent = "Free shipping this week";
          document.body.prepend(banner);
        },
        eligible: () => true,
      },
      {
        label: "unrelated siblings reordered",
        apply: () => {
          // The last container that holds two or more children and none of the targets.
          for (const box of elements().reverse()) {
            if (
              box.children.length < 2 ||
              box.querySelector("[data-target]") ||
              box.hasAttribute("data-target")
            )
              continue;
            box.append(box.children[0] as Element);
            return;
          }
        },
        eligible: () => true,
      },
      {
        label: "hashed classes renamed",
        apply: () => {
          for (const el of elements()) {
            for (const c of Array.from(el.classList)) {
              if (!stableClass(c)) {
                el.classList.remove(c);
                el.classList.add(`${c.slice(0, 3)}_x9Q${c.length}zz`);
              }
            }
          }
        },
        eligible: () => true,
      },
      {
        label: "the element's text changed",
        apply: () => {
          const t = document.querySelector("[data-target]");
          if (t && t.children.length === 0) t.textContent = "Changed copy";
        },
        // When another element still carries the old text, the text search rightly prefers it.
        eligible: (el) => el.children.length === 0 && uniqueText(el),
      },
      {
        label: "a wrapper div added around its parent",
        apply: () => {
          const t = document.querySelector("[data-target]");
          const parent = t?.parentElement;
          if (!parent || parent === document.body) return;
          const wrap = document.createElement("div");
          parent.replaceWith(wrap);
          wrap.append(parent);
        },
        eligible: (el) => el.parentElement !== document.body && uniqueText(el),
      },
    ];
    for (const m of mutations) {
      loadFixture(read(name));
      const count = elements().length;
      for (let i = 0; i < count; i++) {
        loadFixture(read(name));
        const el = elements()[i] as Element;
        if (!m.eligible(el)) continue;
        const anchor = buildAnchor({ el, point: null });
        if (!anchor) continue;
        el.setAttribute("data-target", "");
        m.apply();
        const found = resolveAnchor(anchor, document);
        expect(found?.el === el, `${m.label}: ${anchor.selector} / ${anchor.xpath}`).toBe(true);
      }
    }
  });
});

describe("shortness", () => {
  it("a test id or a stable id gives one compound; inside one, at most three", () => {
    loadFixture(read("marketing"));
    const one = (sel: string | null) =>
      (sel ?? "").split(/\s+>?\s*|\s*>\s*/).filter(Boolean).length;
    expect(buildSelector(document.querySelector('[data-testid="subscribe"]') as Element)).toBe(
      '[data-testid="subscribe"]',
    );
    expect(buildSelector(document.getElementById("headline") as Element)).toBe("#headline");
    expect(
      one(buildSelector(document.querySelector('[data-qa="bean-sidama"] h3') as Element)),
    ).toBeLessThanOrEqual(3);
    expect(
      one(buildSelector(document.querySelector("#signup button") as Element)),
    ).toBeLessThanOrEqual(3);
  });
});

describe("name rules", () => {
  const table: [string, boolean][] = [
    ["a", false],
    ["x".repeat(49), false],
    ["headline", true],
    ["main-panel", true],
    ["site_header", true],
    [":r1:", false],
    ["radix-:r0:", false],
    ["md:flex", false],
    ["w-1/2", false],
    ["text-sm/6", false],
    ["ember1234", false],
    ["post-48213", false],
    ["css-1x2y345", false],
    ["sc-bdVaJa", false],
    ["svelte-1abc", false],
    ["astro-XYZ12", false],
    ["jsx-284756", false],
    ["headlessui-menu", false],
    ["react-aria-5", false],
    ["mantine-x1y2", false],
    ["ng-star-inserted", false],
    ["_ngcontent-c1", false],
    ["v-cloak", false],
    ["Button_root__3xK2a", false],
    ["title--a1b2c", false],
    ["bdVaJa", false],
    ["kXyQz", false],
    ["navBar", true],
    ["MuiButton", true],
    ["primaryButton", true],
    ["PageHeader", true],
    ["h1", true],
    ["col-2", true],
    ["grid-cols-3", true],
    ["mt-2", true],
    ["px-4", true],
    ["item-12", true],
    ["abc12", false],
    ["user42name", false],
    ["v2", true],
    ["ab", true],
    ["field-7", true],
    ["page.title", false],
    ["data[1]", false],
    ["hero copy", false],
    ["emoji-☕", false],
    ["Card_title__d4E5f", false],
    ["Logo_mark__Qw3rT", false],
    ["kebab-case-name", true],
    ["snake_case_name", true],
    ["XMLHttp", false],
    ["iPhone", false],
    ["eBayItem", false],
    ["loading-1", true],
    ["max-w-7xl", true],
    ["sm-px-6", true],
    ["abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuv", true],
    ["abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvw", false],
  ];
  it.each(table)("stableName(%j) is %s", (name, expected) => {
    expect(stableName(name)).toBe(expected);
  });

  it.each(["active", "is-open", "has-error", "js-toggle", "hidden", "dark", "selected"])(
    "state class %s is not stable",
    (c) => expect(stableClass(c)).toBe(false),
  );

  it("attributes", () => {
    expect(stableAttr("data-testid", "subscribe")).toBe(true);
    expect(stableAttr("data-cy", 'a"b')).toBe(false);
    expect(stableAttr("data-qa", "x".repeat(61))).toBe(false);
    expect(stableAttr("role", "menuitem")).toBe(true);
    expect(stableAttr("href", "/pricing")).toBe(true);
    expect(stableAttr("href", "/item/1234")).toBe(false);
    expect(stableAttr("href", "/a?b=c")).toBe(false);
    expect(stableAttr("href", "https://x.test/")).toBe(false);
    expect(stableAttr("class", "card")).toBe(false);
    expect(stableAttr("id", "headline")).toBe(false);
    expect(stableAttr("style", "color:red")).toBe(false);
    expect(stableAttr("data-overmark-open", "")).toBe(false);
  });

  it("the path fallback stops at a stable id", () => {
    loadFixture(read("generated-ids"));
    const el = document.querySelector("#main-panel span") as Element;
    expect(pathSelector(el)).toBe("#main-panel > span:nth-child(2)");
  });
});

describe("snippet", () => {
  it("collapses whitespace, drops controls and bidi, cuts at 200", () => {
    expect(cleanSnippet("  a\n\t b  ")).toBe("a b");
    expect(cleanSnippet("a\u0000b\u202Ec\u2066d")).toBe("abcd");
    const long = "é".repeat(300);
    expect(cleanSnippet(long)).toHaveLength(200);
    const emoji = `${"a".repeat(199)}😀b`;
    expect(cleanSnippet(emoji)).toBe("a".repeat(199));
    expect(cleanSnippet("\u200B \u00A0")).toBe("");
  });

  it("falls back to attributes, then to the tag, never the value", () => {
    loadFixture(
      '<img alt=" A  bag " src="x.png"><input value="secret" placeholder="Search"><input value="secret"><button aria-label="Close" title="t"></button><div></div>',
    );
    const [img, input1, input2, button, div] = elements() as Element[];
    expect(snippetOf(img as Element)).toBe("A bag");
    expect(snippetOf(input1 as Element)).toBe("Search");
    expect(snippetOf(input2 as Element)).toBe("<input>");
    expect(snippetOf(button as Element)).toBe("Close");
    expect(snippetOf(div as Element)).toBe("<div>");
    expect(isTagSnippet("<div>")).toBe(true);
    expect(isTagSnippet("<b>bold</b>")).toBe(false);
  });
});

describe("resolveAnchor", () => {
  it("never throws on hostile strings", () => {
    loadFixture(read("marketing"));
    for (const selector of ["<img src=x onerror=alert(1)>", "]]]", "a[href=", "*", ""]) {
      for (const xpath of ['")]|//script', "/html/body/(", "//*", ""]) {
        expect(() =>
          resolveAnchor(
            { selector, xpath, textSnippet: "<script>alert(1)</script>", offsetX: 0, offsetY: 0 },
            document,
          ),
        ).not.toThrow();
      }
    }
  });

  it("disambiguates a selector with several matches by text", () => {
    loadFixture(read("list"));
    const found = resolveAnchor(
      { selector: "li.card h3", xpath: "/nope", textSnippet: "Gamma", offsetX: 0.5, offsetY: 0.5 },
      document,
    );
    expect(found?.el.textContent).toBe("Gamma");
    expect(found?.via).toBe("selector");
  });

  it("text match needs exactly one element and never uses a tag snippet", () => {
    loadFixture(read("list"));
    const base = { selector: "#gone", offsetX: 0.5, offsetY: 0.5 };
    expect(
      resolveAnchor({ ...base, xpath: "/html/body/x/h3[1]", textSnippet: "Beta" }, document)?.via,
    ).toBe("text");
    expect(
      resolveAnchor({ ...base, xpath: "/html/body/x/p[1]", textSnippet: "Same text" }, document),
    ).toBeNull();
    expect(
      resolveAnchor(
        { ...base, xpath: "/html/body/x/button[9]", textSnippet: "<button>" },
        document,
      ),
    ).toBeNull();
  });
});
