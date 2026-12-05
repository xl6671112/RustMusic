import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const require = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url);
const { chromium } = require("playwright");
console.log("Starting isolated theme fixture");
const server = await createServer({
  configFile: false,
  plugins: [react(), {
    name: "isolated-theme-css-sources", enforce: "pre",
    transform(code, id) {
      if (id.replaceAll("\\", "/").endsWith("/src/index.css")) return code.replace('@import "tailwindcss";', '@import "tailwindcss" source(".");\n@source "../scripts/fixtures/dark-resize.tsx";');
    },
  }, tailwindcss()],
  cacheDir: "node_modules/.vite-dark-resize",
  optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client", "react/jsx-dev-runtime", "zustand", "lucide-react"] },
  server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null },
});
await server.listen();
console.log("Starting isolated headless browser");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const output = "outputs/dark-resize";
await mkdir(output, { recursive: true });
const errors = [], checks = [];
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.resizeCalls = []; window.windowHandlers = []; window.maximized = false;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: callback => callback,
      invoke: async (command, args) => {
        if (command === "plugin:window|is_maximized") return window.maximized;
        if (command === "plugin:event|listen") { window.windowHandlers.push({ ...args }); return window.windowHandlers.length; }
        if (command === "plugin:window|start_resize_dragging") window.resizeCalls.push(args);
        return null;
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/dark-resize.html`);
  console.log("Waiting for theme fixture");
  await page.waitForFunction(() => !!window.__renderDarkResize);
  const contrast = async selector => page.locator(selector).evaluate(element => {
    const rgb = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = channels => channels.map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const style = getComputedStyle(element);
    let ancestor = element;
    while (ancestor && getComputedStyle(ancestor).backgroundColor === "rgba(0, 0, 0, 0)") ancestor = ancestor.parentElement;
    const background = getComputedStyle(ancestor || document.body).backgroundColor;
    const a = lum(rgb(style.color)), b = lum(rgb(background));
    return { foreground: style.color, background, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
  });
  for (const ui of ["standard", "skeuo", "liquid"]) {
    console.log(`Verifying ${ui}`);
    await page.evaluate(ui => window.__renderDarkResize(ui, "dark"), ui);
    await page.waitForFunction(ui => document.documentElement.dataset.ui === ui, ui);
    await page.waitForTimeout(400);
    const detail = await contrast('[data-contrast="raised-tertiary"]');
    assert(detail.ratio >= 4.5, `${ui}: small explanatory text must remain readable on raised dark panels: ${JSON.stringify(detail)}`);
    const native = await contrast('select[aria-label="原生选择"]');
    assert(native.ratio >= 7, `${ui}: native dropdowns must not become dark text on dark backgrounds`);
    const placeholder = await page.locator("input").evaluate(element => getComputedStyle(element, "::placeholder").color);
    assert.notEqual(placeholder, "rgb(0, 0, 0)");
    const directions = await page.locator("[data-window-resize]").evaluateAll(elements => elements.map(element => element.dataset.windowResize));
    assert.equal(directions.length, 8, "Every frameless edge and corner needs a native resize affordance");
    for (const direction of directions) {
      const handle = page.locator(`[data-window-resize="${direction}"]`);
      const rect = await handle.boundingBox();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("data-window-resize"), { x, y }), direction, "Title drag overlays must not steal resize input");
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.up();
      assert.equal(await page.evaluate(() => window.resizeCalls.at(-1)?.value), direction);
    }
    const beforeRightClick = await page.evaluate(() => window.resizeCalls.length);
    await page.locator('[data-window-resize="SouthEast"]').click({ button: "right" });
    assert.equal(await page.evaluate(() => window.resizeCalls.length), beforeRightClick, "Context clicks must never begin resizing");
    const accents = await page.evaluate(() => window.__accents);
    for (const accent of accents) {
      await page.evaluate(({ ui, accent }) => window.__renderDarkResize(ui, "dark", accent), { ui, accent });
      const fill = await contrast("[data-accent-fill]");
      assert(fill.ratio >= 4.5, `${ui}/${accent}: filled button text must contrast with the chosen accent: ${JSON.stringify(fill)}`);
    }
    await page.evaluate(ui => window.__renderDarkResize(ui, "dark"), ui);
    await page.screenshot({ path: `${output}/${ui}-dark.png` });
    await page.evaluate(() => { window.maximized = true; for (const listener of window.windowHandlers.filter(item => item.event === "tauri://resize")) listener.handler({ payload: { width: 1920, height: 1080 } }); });
    await page.waitForFunction(() => document.querySelectorAll("[data-window-resize]").length === 0);
    await page.evaluate(() => { window.maximized = false; for (const listener of window.windowHandlers.filter(item => item.event === "tauri://resize")) listener.handler({ payload: { width: 1100, height: 740 } }); });
    await page.waitForFunction(() => document.querySelectorAll("[data-window-resize]").length === 8);
    await page.evaluate(ui => window.__renderDarkResize(ui, "light"), ui);
    await page.waitForTimeout(400);
    const light = await page.locator("html").evaluate(element => ({ tertiary: getComputedStyle(element).getPropertyValue("--ink-3").trim(), foreground: element.style.getPropertyValue("--accent-on") }));
    assert.equal(light.tertiary, ({ standard: "#8d99ab", skeuo: "#828c9b", liquid: "#6a7688" })[ui], "Dark fixes must preserve existing light theme text");
    assert.equal(light.foreground, "#fff", "Light accent treatment remains unchanged");
    await page.screenshot({ path: `${output}/${ui}-light.png` });
    checks.push({ ui, tertiaryContrast: detail, nativeContrast: native, accentCases: accents.length, eightDirections: true, maximizedHidden: true, lightPreserved: true });
  }
  assert.deepEqual(errors, []);
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: true, checks, scope: "Isolated headless fixture, mocked native resize commands; no live player or desktop manipulation", errors }, null, 2));
  console.log("PASS: 3 dark themes, 45 accent contrasts, themed native controls, 8 resize directions, maximized gating and preserved light appearance");
} finally {
  await browser.close();
  await server.close();
}
