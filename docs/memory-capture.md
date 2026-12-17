# Capturing city memory (#853)

In a Chromium Playwright test, import `captureMemory` from `./memory-capture` and call `await captureMemory(page)` after the scene settles. The helper samples the page, attached workers and a single drawn frame on demand. It returns bytes and leaves garbage collection to the browser.

Run `pnpm e2e --project chromium e2e/background-jobs.spec.ts -g "memory capture"` to get a JSON attachment on a fresh city. This test forces collection before each measurement and holds three views of one 64 MiB allocation. Page backing storage should increase by about 64 MiB.

## Example readings in MiB

Both runs used the production build at `6a61f7e`, `scaleCityFile(500_000)`, SwiftShader, Low, 320 × 200 and a pixel ratio of 1. To reproduce, serve the fixture as `Scale.city`, open `/?flush&preset=low&load=Scale.city` (append `&webgl` for WebGL 2) and wait for render and preset readiness. Use the city camera at [6000, 8400, 15800] looking at [6000, 0, 5600], flush the view, wait for `data-render-settled` and capture once.

WebGL 2 used Chromium 156 with 509,590 residents at readout. WebGPU used Chromium 153 with 504,008. These are independent examples. The running cities reached different ticks and the browsers differ, so the columns cannot establish which backend uses less memory.

| Counter | WebGL 2 | WebGPU |
| --- | ---: | ---: |
| Page heap | 126.5 | 125.2 |
| Page backing storage | 427.4 | 469.0 |
| Simulation heap | 73.9 | 82.1 |
| Simulation backing storage | 393.3 | 261.0 |
| Job worker heap | 2.8 | 2.1 |
| Job worker backing storage | 29.2 | 18.3 |
| Helper A heap | 2.4 | 4.5 |
| Helper A backing storage | 14.1 | 27.0 |
| Helper B heap | 2.4 | 5.5 |
| Helper B backing storage | 14.0 | 27.0 |
| Vertex attributes | 15.9 | 15.9 |
| Index attributes | 3.0 | 3.0 |
| Textures | 3.9 | 3.9 |
| Active frame targets | 2.0 | 2.0 |

Helpers are listed in attachment order. Each V8 isolate reports its own backing storage, including external strings. A buffer with several typed views counts once within an isolate. Shared data can overlap across isolates. Measurements occur in sequence and a transfer can move ownership between readings.

The last four rows are renderer estimates. Texture and frame target bytes can overlap. The browser-wide memory API was unavailable in both runs and returned `null` in the capture. Do not sum the rows or interpret them as total tab or resident GPU memory.
