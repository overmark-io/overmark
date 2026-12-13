// @vitest-environment jsdom
import type { Person } from "@overmark/shared/types";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Body, Name } from "./Body";
import { plainBody } from "./text";

// Dashboard design §8 and §11.2 "Body renderer": mentions, unknown tokens, links accepted and
// refused, and hostile strings render as text (no element is created from data).

afterEach(cleanup);

const rita: Person = { type: "user", id: "u_rita", name: "Rita <b>Reporter</b>", staff: false };

const HOSTILE = [
  '<img src=x onerror="window.__xss=1">',
  "<script>window.__xss=2</script>",
  '<b onmouseover="window.__xss=3">x</b>',
  "javascript:window.__xss=4",
  '<a href="javascript:alert(1)">click</a>',
  '<iframe srcdoc="<script>parent.__xss=7</script>">',
  "<svg/onload=alert(1)>",
].join(" ");

/** Every element under `root`, by tag name. */
const tags = (root: Element) => [...root.querySelectorAll("*")].map((e) => e.tagName.toLowerCase());

describe("comment body", () => {
  it("renders mentions as spans and unknown tokens as literal text", () => {
    const { container } = render(
      <Body body={"Hi @[user:u_rita] and @[user:u_gone]"} mentions={[rita]} />,
    );
    const p = container.querySelector("p") as HTMLElement;
    expect(p.querySelector("[data-slot=mention]")?.textContent).toBe("@Rita <b>Reporter</b>");
    expect(p.textContent).toBe("Hi @Rita <b>Reporter</b> and @[user:u_gone]");
    expect(tags(p)).toEqual(["span"]);
  });

  it("links http(s) URLs without credentials, opened safely; refuses everything else", () => {
    const { container } = render(
      <Body
        body={
          "See https://example.com/a?b=1. Not javascript:alert(1) nor https://u:p@example.com/ nor ftp://x.test"
        }
        mentions={[]}
      />,
    );
    const links = [...container.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.com/a?b=1"]);
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer nofollow ugc");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.textContent).toBe("https://example.com/a?b=1");
  });

  it("hostile markup stays text: no element is created from data", () => {
    const { container } = render(<Body body={HOSTILE} mentions={[]} />);
    const p = container.querySelector("p") as HTMLElement;
    expect(tags(p)).toEqual([]);
    expect(p.textContent).toBe(HOSTILE);
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it("a hostile URL candidate becomes a link only to its parsed, http(s) part", () => {
    const { container } = render(
      <Body body={"https://example.com/?q=<svg/onload=alert(1)>"} mentions={[]} />,
    );
    const a = container.querySelector("a") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe("https://example.com/?q=");
    expect(tags(container.querySelector("p") as HTMLElement)).toEqual(["a"]);
    expect(container.textContent).toBe("https://example.com/?q=<svg/onload=alert(1)>");
  });

  it("names are text with their kind marked; a guest called Admin ✔ still carries Guest", () => {
    const { container } = render(
      <>
        <Name who={{ type: "guest", name: "Admin ✔ <img src=x onerror=alert(1)>" }} />
        <Name who={{ type: "api_key", name: "CI agent" }} />
        <Name who={{ type: "user", name: "Olivia" }} />
      </>,
    );
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.textContent).toBe(
      "Admin ✔ <img src=x onerror=alert(1)>GuestCI agentAPI keyOlivia",
    );
  });

  it("plain text for rows and labels", () => {
    expect(plainBody("Hi @[user:u_rita] @[guest:g_x]", [rita])).toBe(
      "Hi @Rita <b>Reporter</b> @[guest:g_x]",
    );
  });
});
