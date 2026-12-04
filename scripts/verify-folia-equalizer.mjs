import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
const server = await createServer({ root, configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true, include: ["react", "zustand", "@tauri-apps/api/core"] }, server: { host: "127.0.0.1", port: 14801, strictPort: false, hmr: false, watch: { ignored: ["**/src-tauri/**", "**/outputs/**", "**/_release/**", "**/_third_party/**"] } } });
server.middlewares.use(async (req, res, next) => {
  if (req.url !== "/__equalizer") return next();
  res.setHeader("content-type", "text/html");
  res.end(await server.transformIndexHtml(req.url, `<!doctype html><html><body><script type="module">
    import{useStore}from'/src/store/index.ts';
    import{createEqualizerSource}from'/src/foliaExtensions/equalizer.ts';
    import{registerFoliumEqualizerSource,createFoliumEqualizerService,resetFoliumEqualizerWriteLimitsForTest}from'/_third_party/folia-web/src/mods/folium/equalizer/service.ts';
    window.test={store:useStore,create:createEqualizerSource,register:registerFoliumEqualizerSource,service:createFoliumEqualizerService,reset:resetFoliumEqualizerWriteLimitsForTest};
  </script></body></html>`));
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => { window.calls.push({ command, args }); return null; }, transformCallback: () => 1 };
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__equalizer`);
  await page.waitForFunction(() => !!window.test);
  const checks = await page.evaluate(async () => {
    const { store, create, register, service, reset } = window.test;
    const checks = [], base = [-1, 1, 2, 3, 4, 3, 2, 1, 0, -2];
    const equal = (actual, expected, message) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error(`${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`); };
    const check = (condition, message) => { if (!condition) throw Error(message); };
    const mod = (id, permissions = ["equalizer.control"]) => ({ id, name: id, permissions });
    const setup = (enabled = true) => { reset(); store.setState({ eqGains: [...base], eqEnabled: enabled, view: "library", nowPlayingOpen: false }); const events = []; const source = create(value => events.push(value)); register(source); return { source, api: service(mod("fixture"), "main"), events }; };
    const flush = () => new Promise(resolve => setTimeout(resolve, 190));

    {
      const { source, api, events } = setup(false);
      check(api.applyCurve([100, -100, 1.234]).ok, "A permitted mod must control the actual player EQ");
      equal(store.getState().eqGains, [12, -12, 1.2, 0, 0, 0, 0, 0, 0, 0], "Curves must match host band count and limits");
      check(!store.getState().eqEnabled, "A mod must never enable EQ without the user");
      await flush();
      const call = window.calls.filter(call => call.command === "set_eq").at(-1);
      equal(call?.args, { gains: [12, -12, 1.2, 0, 0, 0, 0, 0, 0, 0], enabled: false }, "Store write must reach the real setEq IPC path");
      check(events.at(-1)?.origin.modId === "fixture", "EQ change events must name the controlling mod");
      check(api.releaseCurve(), "Owner must be able to release its curve");
      equal(store.getState().eqGains, base, "Release must restore the user's curve");
      source.dispose(); checks.push("Actual setEq IPC, normalization, event ownership and disabled EQ preservation");
    }
    {
      const { source, api } = setup();
      api.applyCurve([5]);
      check(!service(mod("other"), "main").releaseCurve(), "Another mod must not release the active owner");
      source.syncMods([{ id: "fixture", enabled: false }]);
      equal(store.getState().eqGains, base, "Disabling a mod must release its curve");
      reset(); api.applyCurve([6]); source.dispose();
      equal(store.getState().eqGains, base, "Stopping the runtime must release the curve");
      source.dispose(); checks.push("Disable, foreign ownership and idempotent runtime shutdown restore user settings");
    }
    {
      const { source, api } = setup();
      api.applyCurve([5]);
      const manual = [1, 2, 3, 4, 5, 4, 3, 2, 1, 0];
      store.getState().setEq(manual, true);
      check(!api.releaseCurve(), "Manual edits must revoke module ownership");
      source.dispose(); equal(store.getState().eqGains, manual, "Dispose must never overwrite a user's later edit");
      const next = setup(); next.api.applyCurve([5]);
      store.getState().setEq(store.getState().eqGains, false);
      next.source.dispose(); equal(store.getState().eqGains, base, "Toggling EQ alone must retain the restorable curve");
      check(!store.getState().eqEnabled, "Cleanup must keep the user's switch setting");
      const matching = setup(); matching.api.applyCurve([5]);
      store.getState().setEq(store.getState().eqGains, true);
      matching.source.dispose(); equal(store.getState().eqGains[0], 5, "Explicitly choosing the same curve must still count as user takeover");
      checks.push("Manual user takeover survives dispose; user switch changes survive curve restoration");
    }
    {
      const { source, api } = setup(); api.applyCurve([5]);
      const second = service(mod("second"), "main"); second.applyCurve([8]);
      check(!api.releaseCurve(), "A previous owner must not overwrite a later module");
      check(second.releaseCurve(), "The current owner must be releasable");
      equal(store.getState().eqGains, base, "Releasing the second module must restore the user, not the first module");
      source.dispose(); checks.push("Multiple modules never restore another module's stale curve");
    }
    {
      const { source, api } = setup();
      for (const mode of [{ kind: "preset", id: "lofi" }, { kind: "preset", id: "radio" }, { kind: "preset", id: "hall" }, { kind: "preset", id: "bass" }, { kind: "custom", id: "custom1" }, { kind: "custom", id: "custom2" }]) {
        equal(api.setMode(mode), { ok: false, reason: "unknown-mode" }, "Unsupported Folia modes must fail explicitly");
        equal(store.getState().eqGains, base, "Unknown modes must preserve the current EQ");
      }
      check(api.setMode({ kind: "preset", id: "vocal" }).ok, "A real host preset must be supported");
      equal(store.getState().eqGains, [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1], "Vocal must match the actual host preset");
      source.dispose(); checks.push("Supported host presets write real settings; unsupported Folia effects preserve them");
    }
    {
      const { source, api } = setup();
      let denied = false; try { service(mod("denied", []), "main").applyCurve([5]); } catch (error) { denied = String(error).includes("permission-denied"); }
      check(denied, "Original control permissions must remain enforced");
      store.setState({ view: "settings" });
      equal(api.applyCurve([5]), { ok: false, reason: "panel-open" }, "An open settings page must protect user editing");
      store.setState({ view: "library" });
      check(api.applyCurve([5]).ok, "First authorized write must succeed");
      equal(api.applyCurve([6]), { ok: false, reason: "rate-limited" }, "Original write limits must remain enforced");
      equal(api.applyCurve([5]).ok, true, "Repeated identical writes must remain accepted and uncounted");
      source.dispose(); checks.push("Original permission, settings protection, write limits and no-op semantics");
    }
    register(null); return checks;
  });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
