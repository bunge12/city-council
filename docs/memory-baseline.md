# Memory during play (#852)

A player saw a tab approach 2 GB. The [PRD](PRD.md) aims for about 500 MB at 500,000 residents. The player's browser, counter, graphics settings, save and session length are unknown.

## Run

- `6a61f7e`, production Vite build, Node 22.23.4, Playwright 1.63.0 and headless Debian Chromium 156.0.8078.79. Linux cloud container on AMD EPYC 9V74, four CPUs of quota and 32 GiB of memory. Other jobs shared the machine.
- WebGL 2, 1280 × 720 CSS pixels, device pixel ratio 1. A fresh browser with a single game tab per run. The preset in the address skips first-run benchmarking. Normal frames and autosave, no test switch, no forced garbage collection.
- Start the default empty city (seed 1), then repeat in a fresh browser with the 500k scale fixture (seed 2026). These are different maps. The difference includes the road network, buildings and import path, so it cannot give a cost per resident.
- Load means the renderer is ready and the preset has settled. Chunks can still be streaming in the scale city. For play, send four wheel events at the viewport centre, alternating −600 and +600 pixels, each followed by five seconds. For idle, leave the game running in the foreground for another 30 seconds without input.

## Counters

Use Chromium DevTools Protocol (CDP) `SystemInfo.getProcessInfo` from the browser connection. At one-second intervals and at each checkpoint, read Linux `/proc/<pid>/status` for these processes. Take the largest renderer's `VmRSS` as a proxy for the active game renderer, excluding spare renderers. Report the GPU process separately. Sampled peaks can miss short spikes.

`VmRSS` includes resident shared pages. `RssAnon` is the anonymous portion. The page's CDP `Runtime.getHeapUsage` reports V8 `usedSize` and `backingStorageSize` for the inspected isolate. Worker isolates have separate heaps. These figures overlap with process memory. Adding them would double-count memory. None is guaranteed to match the player's browser tab counter.

## Low preset results

Memory in MiB (1,048,576 bytes). Peak is the highest sampled renderer RSS since the previous checkpoint or navigation. Times are approximate seconds from navigation, before the page queries for that checkpoint. Software rendering and input delivery add time to the scheduled waits.

| Map | Stage | Seconds | Residents | Renderer RSS | Peak | Renderer anonymous | GPU process RSS | Page heap used | Page backing storage |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Empty | load | 18 | 0 | 286 | 286 | 210 | 175 | 24.8 | 54.6 |
| Empty | play | 85 | 0 | 291 | 295 | 215 | 174 | 27.2 | 61.9 |
| Empty | idle | 126 | 0 | 291 | 298 | 214 | 175 | 21.4 | 61.5 |
| Scale | load | 125 | 512,650 | 1386 | 1479 | 1304 | 178 | 99.7 | 432.4 |
| Scale | play | 181 | 518,686 | 1483 | 1931 | 1406 | 185 | 96.1 | 474.1 |
| Scale | idle | 215 | 521,477 | 1702 | 1754 | 1624 | 189 | 96.8 | 499.5 |

## What this establishes

The scale renderer reached **1,931 MiB (2.02 GB)** during the play interval, fell to 1,483 MiB at the checkpoint, then rose to 1,702 MiB after idle. That last reading was 316 MiB above load. The population rose by 8,827 over the sequence and the building layer reported 569, 1,228 and 2,944 buildings drawn. The city was still changing and filling in. The peak is real for this process, but it cannot be attributed to zoom alone. The GPU process stayed below 190 MiB at all three checkpoints.

A separate Low run of the same 500k fixture waited for all building chunks to finish. It timed out after 240 seconds. While waiting, the renderer's kernel high-water mark (`VmHWM`) reached 2,009,328 KiB, **2.06 GB** decimal. Its current RSS then measured 1,378,820 KiB (1.41 GB). A momentary peak at the reported scale is possible even at 720p on Low. The probe cannot identify the allocation behind the peak. I stopped exploratory Balanced runs before collecting complete checkpoints.

The empty renderer finished 5 MiB above load. For the large city the page's live JS heap alone missed hundreds of MiB of backing storage. Investigate buffer ownership and temporary allocations around import and saves (#853) before blaming graphics settings. Repeat the same camera route after loading settles, in a longer session with multiple autosaves (#854). The single short sequence here cannot establish a retained leak or rule one out.

To match the player's reading, record the browser and exact counter (ideally a screenshot), save and population, session length, display resolution and scaling, preset, backend, and what happened immediately before and after the peak. Recheck on hardware acceleration. A software-rendered GPU process has different memory costs.

## Repeat the run

From the repo root after the [usual setup](../CONTRIBUTING.md#setup), build the client with `pnpm --filter @city-council/client build`. Generate the fixture from the same checkout. The shell snippet uses Vite only to load the repo's TypeScript fixture builder.

```sh
node --input-type=module <<'JS'
import { createServer } from './packages/client/node_modules/vite/dist/node/index.js'
import { writeFileSync } from 'node:fs'
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
})
try {
  const { scaleCityFile } = await vite.ssrLoadModule('/e2e/scale-city-files.ts')
  writeFileSync('packages/client/dist/Scale.city', scaleCityFile(500_000).bytes)
} finally {
  await vite.close()
}
JS
pnpm --filter @city-council/client preview --port 4186
```

At this commit the file had 25,456,704 bytes, 500,306 residents and 48,581 buildings. The sim runs during loading, so the population at the first reading can differ.

Launch a fresh headless Chromium with Playwright for each run, with `executablePath: '/usr/bin/chromium'` and `args: ['--enable-unsafe-swiftshader']`. Open the preview at `/?webgl&seed=2026&preset=low` or append `&load=Scale.city` for the populated city. The query parameter `seed` has no effect here. The new city uses `NEW_CITY_SEED` and the fixture carries its own seed. Confirm `window.cityCouncil.renderStatus().backend`, `document.body.dataset.preset` and the city name. Start sampling at navigation. Wait for `renderReady` and `presetSettled` to read `"true"` on the body dataset. Then follow the steps above, using Playwright `page.mouse.wheel(0, delta)` on the empty map. On the scale map, poll readiness every 500 ms, then use CDP `Input.dispatchMouseEvent` with `type: "mouseWheel"`, `x: 640`, `y: 360`, `deltaX: 0` and the same `deltaY` values. The empty run also waited for `buildingsPending === "0"` because there were no buildings.

For example, inside a Playwright script on Linux, create the sessions once with `const browserCDP = await browser.newBrowserCDPSession()` and `const pageCDP = await page.context().newCDPSession(page)`. Use this snapshot at each checkpoint. For the one-second samples only collect the process rows.

```js
import { readFileSync } from "node:fs";

async function processes() {
  const { processInfo } = await browserCDP.send("SystemInfo.getProcessInfo");
  const rows = [];
  for (const { id, type } of processInfo) {
    if (type !== "renderer" && type !== "GPU") continue;
    try {
      const status = readFileSync(`/proc/${id}/status`, "utf8");
      const mib = key => Number(status.match(new RegExp("^" + key + ":\\s+(\\d+)", "m"))[1]) / 1024;
      rows.push({ id, type, rss: mib("VmRSS"), anon: mib("RssAnon"), high: mib("VmHWM") });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return rows;
}

console.log(await processes(), await pageCDP.send("Runtime.getHeapUsage"));
```
