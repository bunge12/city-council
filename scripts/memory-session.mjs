/* global window, document */
// Manual Chromium session (#854). See docs/memory-session.md. No CI timing gates.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { createServer } from "../packages/client/node_modules/vite/dist/node/index.js";
import { captureMemory } from "../e2e/memory-capture.ts";

const gpu = process.argv[2] === "webgpu";
assert(["webgl2", "webgpu"].includes(process.argv[2]));
const scale = process.env.MEMORY_RESIDENTS === undefined ? null : Number(process.env.MEMORY_RESIDENTS);
assert(scale === null || [0, 50000, 200000, 500000].includes(scale));
const short = process.argv.includes("--smoke");
const url = process.env.BASE_URL || "http://localhost:4173/";
const size = { width: Number(process.env.WIDTH || 1280), height: Number(process.env.HEIGHT || 720) };
const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
const { town, edit } = await (async () => {
  try {
    if (scale !== null) {
      const { createState, deserialize, serialize } = await vite.ssrLoadModule("/packages/sim/src/index.ts");
      const { scaleCityFile } = await vite.ssrLoadModule("/e2e/scale-city-files.ts");
      const state = scale === 0 ? createState(1) : deserialize(scaleCityFile(scale).bytes).state;
      state.speed = 0;
      return { town: Buffer.from(serialize(state)) };
    }
    const { trafficTownFile } = await vite.ssrLoadModule("/e2e/traffic-town.ts");
    const { serialize, segmentEnds, segmentTypeId } = await vite.ssrLoadModule("/packages/sim/src/index.ts");
    const { state, street } = trafficTownFile();
    assert(street >= 0);
    state.speed = 0;
    return { town: Buffer.from(serialize(state)), edit: {
      segments: [street], ends: [segmentEnds(state.roads, street)], types: [segmentTypeId(state.roads, street)],
    } };
  } finally {
    await vite.close();
  }
})();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: gpu ? ["--enable-unsafe-webgpu", ...(process.env.SWIFTSHADER ? [
    "--disable-gpu-compositing", "--disable-vulkan-surface", "--use-angle=swiftshader", "--enable-features=Vulkan",
    "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader",
  ] : [])] : [],
});
try {
  await run();
} finally {
  await browser.close();
}

async function run() {
  const page = await browser.newPage({ viewport: size });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.text().includes("WebGPU Device Lost")) errors.push(m.text()); });
  await page.route("**/Town*.city", route => route.fulfill({ body: town, contentType: "application/octet-stream" }));
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  mkdirSync("test-results", { recursive: true });
  const file = `test-results/memory-${process.argv[2]}-${Date.now()}.jsonl`;
  function report(row) {
    appendFileSync(file, JSON.stringify({ ms: elapsed(), ...row }) + "\n");
    console.log(file, elapsed(), row.stage);
  }
  report({ stage: "start", short, browser: browser.version(), size, backend: process.argv[2] });
  const cdp = await browser.newBrowserCDPSession();
  let peak = 0;
  async function rss() {
    if (process.platform !== "linux") return null;
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    let current = 0;
    for (const { type, id } of processInfo) {
      if (type !== "renderer") continue;
      try {
        const match = readFileSync(`/proc/${id}/status`, "utf8").match(/^VmRSS:\s+(\d+)/m);
        if (match) current = Math.max(current, Number(match[1]) * 1024);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    peak = Math.max(peak, current);
    return current || null;
  }
  async function load(name) {
    // Switching saves includes tearing down the previous graphics device. Share one deadline across navigation and startup.
    const deadline = elapsed() + 180000;
    await page.goto(`${url}?flush&preset=low&${gpu ? "" : "webgl&"}load=${name}.city`, { waitUntil: "commit", timeout: deadline - elapsed() });
    await page.waitForFunction(() => document.body?.dataset.renderReady === "true" && document.body.dataset.presetSettled === "true", null, { timeout: Math.max(1, deadline - elapsed()) });
    return page.evaluate(expected => {
      const city = window.cityCouncil.saves.status.city;
      if (city.name !== expected) throw Error("Wrong save: " + city.name);
      let previous;
      function frame(t) {
        if (previous !== undefined && !window.flushing) window.worstGap = Math.max(window.worstGap, t - previous);
        previous = t;
        window.requestAnimationFrame(frame);
      }
      window.worstGap = 0;
      window.requestAnimationFrame(frame);
      return city.id;
    }, name);
  }
  async function sample(stage) {
    const memory = await captureMemory(page);
    assert.equal(memory.backend, process.argv[2]);
    assert.deepEqual(errors, []);
    const info = await page.evaluate(() => {
      const { mirror, saves } = window.cityCouncil;
      const worstGapMs = window.worstGap;
      window.worstGap = 0;
      return { tick: mirror.state.tick, population: document.querySelector("#population-count").textContent,
        buildings: document.body.dataset.buildingsDrawn, lastSave: saves.status.lastSave, worstGapMs };
    });
    const rendererBytes = await rss();
    report({ stage, ...info, rendererBytes, peakRendererBytes: peak || null, memory });
    peak = 0;
    return info;
  }
  async function pose(height) {
    await page.evaluate(async h => {
      (await window.cityCouncil.camera).rig.setPose([5592, h, 1700 + h * 0.7], [5592, 0, 1700]);
      await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
    }, height);
  }
  async function tour(label) {
    for (const h of [300, 1500, 8400, 300]) await pose(h);
    await page.evaluate(async () => {
      const view = await window.cityCouncil.view;
      window.flushing = true;
      for (let n = 0; n < 8; n++) {
        view.flush();
        if (document.querySelector("#view").dataset.renderSettled === "true") break;
        await new Promise(resolve => window.requestAnimationFrame(resolve));
      }
      await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
      window.flushing = false;
      if (document.querySelector("#view").dataset.renderSettled !== "true") throw Error("Unsettled camera");
    });
    return sample(label);
  }
  async function preset(value) {
    assert.equal(await page.evaluate(async p => {
      const view = await window.cityCouncil.view;
      await view.setPreset(p);
      return view.lighting().preset;
    }, value), value);
  }
  if (scale !== null) {
    report({ stage: "fixture", scale, preset: "low", fileBytes: town.byteLength });
    const poll = setInterval(() => void rss().catch(e => errors.push(e.message)), 1000);
    try {
      await load("TownScale");
      const warm = await tour("warm");
      for (let i = 1; i <= 2; i++) assert.equal((await tour("repeat-" + i)).tick, warm.tick);
      report({ stage: "complete", tours: 3 });
    } finally {
      clearInterval(poll);
    }
    return;
  }
  const first = await load("TownControl");
  const timer = setInterval(() => void rss().catch(e => errors.push(e.message)), 1000);
  try {
    const base = await tour("control-low");
    const duration = short ? 0 : 30 * 60_000;
    let cycle = 0;
    do {
      for (const [step, p] of ["high", "low", "balanced", "low"].entries()) {
        await preset(p);
        console.log("Preset ready", p);
        const row = await tour(`control-${cycle}-${step}-${p}`);
        assert.equal(row.tick, base.tick);
      }
      cycle++;
    } while (cycle < 2 || elapsed() < duration / 2);
    assert.notEqual(await load("TownPlay"), first);
    async function command(type, payload) {
      const result = await page.evaluate(([t, data]) => window.cityCouncil.sendCommand(t, data), [type, payload]);
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    await command("SetSpeed", { speed: 1 });
    await command("BulldozeRoad", edit);
    await command("BuildRoad", { type: "street", from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 } });
    let play = 0;
    do {
      for (const pressed of [true, false]) {
        await page.keyboard.press("7");
        assert.equal(await page.locator("#overlay-traffic").getAttribute("aria-pressed"), String(pressed));
        await page.setViewportSize(pressed ? { width: size.width + 160, height: size.height + 90 } : size);
      }
      await tour("play-" + play++);
      if (!short) await delay(15000);
    } while (elapsed() < duration);
    await page.waitForFunction(() => window.cityCouncil.saves.status.lastSave?.reason === "autosave", null, { timeout: 90000 });
    await delay(5000);
    const end = await sample("idle");
    assert(end.tick > base.tick);
    report({ stage: "complete", cycle, play });
  } finally {
    clearInterval(timer);
  }
}
