// @vitest-environment jsdom
import type { ConsoleEntry, Screenshot } from "@overmark/shared/types";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomPolyfills } from "../test/server";
import { ConsoleLog, consoleText, splitRepeat } from "./ConsoleLog";
import { ScreenshotFigure } from "./ScreenshotFigure";
import { downloadName, screenshotPath } from "./screenshot";

// Screenshots design §10.5 `components.test.tsx`: ConsoleLog and ScreenshotFigure render API
// values as text, the highlight sits where its fractions say, and the console's counts, filter,
// Show all, Show more and Copy work.

const HOSTILE = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';

beforeEach(() => installDomPolyfills());
afterEach(cleanup);

const shot = (over: Partial<Screenshot> = {}): Screenshot => ({
  id: "att_1",
  url: "https://overmark.example/api/v1/attachments/att_1",
  contentType: "image/png",
  width: 1280,
  height: 800,
  size: 217_088,
  highlight: { x: 0.25, y: 0.3, w: 0.375, h: 0.2 },
  point: { x: 0.4375, y: 0.4 },
  createdAt: "2026-11-22T09:14:00.000Z",
  ...over,
});

describe("screenshot helpers", () => {
  it("uses the same-origin path of the absolute URL; the id when the URL is odd", () => {
    expect(screenshotPath(shot())).toBe("/api/v1/attachments/att_1");
    expect(screenshotPath(shot({ url: "javascript:alert(1)" }))).toBe("/api/v1/attachments/att_1");
    expect(screenshotPath(shot({ url: "https://evil.test/x" }))).toBe("/api/v1/attachments/att_1");
    expect(downloadName("c9", shot({ contentType: "image/webp" }))).toBe("overmark-c9.webp");
    expect(downloadName("c9", shot({ contentType: "image/jpeg" }))).toBe("overmark-c9.jpg");
  });
});

describe("ScreenshotFigure", () => {
  it("draws the image at its ratio with the highlight from fractions, and hides it on toggle", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ScreenshotFigure
        screenshot={shot()}
        commentId="c1"
        pageTitle={`${HOSTILE} title`}
        urlPath="/plain"
      />,
    );
    const img = screen.getByRole("img", {
      name: `Screenshot of ${HOSTILE} title when the comment was written`,
    }) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/v1/attachments/att_1");
    expect(img.getAttribute("width")).toBe("1280");
    expect(img.getAttribute("loading")).toBe("lazy");
    // Only the screenshot is an <img>; the hostile title stayed text.
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(container.querySelector("script")).toBeNull();
    const button = screen.getByRole("button", { name: /^Screenshot of / });
    expect(button.style.aspectRatio).toBe("1280 / 800");
    const box = container.querySelector<HTMLElement>("[data-highlight]");
    expect(box?.style.left).toBe("25%");
    expect(box?.style.top).toBe("30%");
    expect(box?.style.width).toBe("37.5%");
    expect(box?.style.height).toBe("20%");
    const pin = container.querySelector<SVGElement>("[data-pin]");
    expect(pin?.style.left).toBe("43.75%");
    expect(pin?.style.top).toBe("40%");
    expect(screen.getByText(/1280 × 800 · 212 KB/)).toBeTruthy();
    // One tab stop opens the viewer: the image button is clickable but not tabbable (review R15).
    expect(button.tabIndex).toBe(-1);
    expect(screen.getByRole("button", { name: "Open screenshot" }).tabIndex).toBe(0);
    const toggle = screen.getByRole("button", { name: "Highlight" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("[data-highlight]")).toBeNull();
    expect(container.querySelector("[data-pin]")).toBeNull();
  });

  it("no Highlight toggle without a highlight or point; a load error offers Retry", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ScreenshotFigure
        screenshot={shot({ highlight: null, point: null })}
        commentId="c1"
        pageTitle={null}
        urlPath="/plain"
      />,
    );
    expect(screen.queryByRole("button", { name: "Highlight" })).toBeNull();
    const img = screen.getByRole("img", {
      name: "Screenshot of /plain when the comment was written",
    });
    img.dispatchEvent(new Event("error"));
    expect(await screen.findByText("Couldn’t load the screenshot.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/api/v1/attachments/att_1?r=1",
    );
  });
});

const entries = (n: number, level: ConsoleEntry["level"] = "error"): ConsoleEntry[] =>
  Array.from({ length: n }, (_, i) => ({ level, message: `Message ${i + 1}` }));

describe("ConsoleLog", () => {
  it("renders hostile messages and sources as text, in a list, with no <pre>", () => {
    const { container } = render(
      <ConsoleLog
        entries={[
          { level: "error", message: HOSTILE, source: HOSTILE, at: "2026-11-22T09:14:03.000Z" },
        ]}
      />,
    );
    expect(container.querySelector("img, script, pre, table")).toBeNull();
    expect(screen.getAllByText(HOSTILE)).toHaveLength(2);
    const list = screen.getByRole("list", { name: "Console" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const time = container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("2026-11-22T09:14:03.000Z");
    expect(time?.textContent).toMatch(/^\d{2}:\d{2}:03$/);
  });

  it("counts errors and warnings and filters by level", async () => {
    const user = userEvent.setup();
    render(
      <ConsoleLog
        entries={[
          { level: "error", message: "E1" },
          { level: "warn", message: "W1" },
          { level: "error", message: "E2" },
        ]}
      />,
    );
    expect(screen.getByText("2 errors")).toBeTruthy();
    expect(screen.getByText("1 warning")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Console" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    await user.click(screen.getByRole("radio", { name: "Warnings" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("W1")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Errors" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    await user.click(screen.getByRole("radio", { name: "All" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  });

  it("no filter when every entry is of one kind", () => {
    render(<ConsoleLog entries={entries(2)} />);
    expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
  });

  it("starts with five rows when longer; Show all shows the rest", async () => {
    const user = userEvent.setup();
    render(<ConsoleLog entries={entries(23)} />);
    const list = screen.getByRole("list", { name: "Console" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    const more = screen.getByRole("button", { name: "Show all 23" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await user.click(more);
    expect(within(list).getAllByRole("listitem")).toHaveLength(23);
    expect(screen.getByRole("button", { name: "Show fewer" })).toBeTruthy();
  });

  it("a collapsed repeat shows as a ×n badge", () => {
    render(<ConsoleLog entries={[{ level: "warn", message: "Slow network detected (×4)" }]} />);
    expect(screen.getByText("Slow network detected")).toBeTruthy();
    expect(screen.getByText("×4")).toBeTruthy();
    expect(splitRepeat("plain")).toEqual({ text: "plain", times: 1 });
    expect(splitRepeat("a (×12)")).toEqual({ text: "a", times: 12 });
  });

  it("Copy console copies one line per shown entry and says so", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const logs: ConsoleEntry[] = [
      { level: "error", message: "Boom", source: "app.js:1:2", at: "2026-11-22T09:14:03.000Z" },
      { level: "warn", message: "Slow" },
    ];
    render(<ConsoleLog entries={logs} />);
    await user.click(screen.getByRole("button", { name: "Copy console" }));
    expect(writeText).toHaveBeenCalledWith(consoleText(logs));
    expect(consoleText(logs)).toMatch(
      /^\[error\] \d{2}:\d{2}:03 Boom \(app\.js:1:2\)\n\[warn\] Slow$/,
    );
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("renders nothing for no entries", () => {
    const { container } = render(<ConsoleLog entries={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
