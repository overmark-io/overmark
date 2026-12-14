import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

// Reuse the workspace's pinned browser tooling without shipping it with the site.
const { chromium } = createRequire(new URL("../../dashboard/package.json", import.meta.url))(
  "@playwright/test",
);
const base = "http://site.local";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    javaScriptEnabled: false,
  });
  await page.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    return origin === base
      ? route.fulfill({ path: `dist${pathname === "/" ? "/index.html" : pathname}` })
      : route.abort();
  });
  await page.goto(`${base}/`);
  for (const file of globSync("**/*.html", { cwd: "dist" })) {
    const path = file === "index.html" ? "/" : `/${file.slice(0, -5)}`;
    const id = path.split("/").pop() || "home";
    const h1 = readFileSync(`dist/${file}`, "utf8").match(/<h1[^>]*>(.*?)<\/h1>/)[1];
    const lines = {
      home: ["Comment", "right here."],
      alternatives: ["Website feedback", "tools compared"],
      terms: ["Overmark Cloud", "Terms of service"],
      privacy: ["Overmark Cloud", "Privacy policy"],
      dpa: ["Data processing", "agreement"],
      subprocessors: ["Overmark Cloud", "Sub-processors"],
      pricing: ["What does", "Overmark cost?"],
      "self-host": ["Run Overmark", "on your server."],
      404: ["Nothing to", "pin here."],
    }[id] || ["Overmark vs", h1.replace("Overmark vs ", "")];
    await page.evaluate(
      async ({ lines, path }) => {
        const logo = document.querySelector(".logo").outerHTML;
        document.body.innerHTML = `<div class="grid" style="height:630px;padding:58px 72px;position:relative">${logo}<div class="ruler" style="top:138px"></div><div style="position:absolute;top:214px;font-size:100px;line-height:1.06;letter-spacing:-.044em;font-weight:650;white-space:nowrap">${lines[0]}<br><span id="target" style="outline:2px solid var(--signal);background:oklch(.677 .208 39/.10);position:relative;padding:0 6px">${lines[1]}<span class="pin" style="right:-30px;top:30px">1</span></span></div><div class="mono" style="font-size:18px;position:absolute;bottom:65px">overmark.io${path === "/" ? "" : path}</div><img id="hand" style="z-index:0;position:absolute;right:0" src="/hand.webp"/></div>`;
        document.querySelector(".logo").style.fontSize = "40px";
        await document.fonts.ready;
        const target = document.querySelector("#target");
        const text = target.parentElement;
        while (text.offsetWidth > 710)
          text.style.fontSize = `${parseInt(text.style.fontSize, 10) - 1}px`;
        const r = target.getBoundingClientRect();
        const hand = document.querySelector("#hand");
        const w = Math.min(635, (1200 - r.right - 62) / 0.983);
        hand.style.width = `${w}px`;
        hand.style.top = `${r.top + 53 - w * 0.412}px`;
        await hand.decode();
      },
      { lines, path },
    );
    await page.screenshot({ type: "jpeg", quality: 90, path: `public/social/${id}.jpg` });
  }
} finally {
  await browser.close();
}
