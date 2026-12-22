# Extended memory session (#854)

Use Node 22.23.4 and installed Playwright Chromium. From the repository root, build and serve the production client with `pnpm --filter @city-council/client build` and `pnpm --filter @city-council/client preview --port 4173`. In a second shell run each backend separately for comparable frame times.

```sh
node --experimental-strip-types scripts/memory-session.mjs webgl2
node --experimental-strip-types scripts/memory-session.mjs webgpu
```

The default session lasts at least 30 minutes. It finishes the current tour before moving on. Software rendering can take longer. Append `--smoke` to skip the timed loops and still run two control cycles and one play tour. The script runs outside the CI projects.

Override `BASE_URL` for a different local preview, `CHROMIUM` for a local browser executable and `WIDTH` and `HEIGHT` for a viewport other than 1280 × 720. Use `SWIFTSHADER=1` for software WebGPU on Linux. A fallback to a different backend fails the run.

## Reading the results

Each line in `test-results/memory-<backend>-<timestamp>.jsonl` records a checkpoint. Only a run ending in `complete` finished. Keep the browser, device, viewport and backend fixed when comparing builds.

- Control loads the paused traffic town. Compare the same step across cycles, allowing the first cycle to warm caches. High, Low, Balanced and Low each use the same camera route. The simulation tick must stay fixed. The script drains queued geometry with the existing flush hook after the route and checks the settled flag after two animation frames. The game draws real frames throughout.
- Play opens another copy under a new save ID, resumes the clock, bulldozes a street and builds one. Each tour toggles the traffic overlay and resizes the viewport. The final sample follows five seconds without input. Check population and drawn buildings for changes before attributing growth to retention.
- On Linux, `rendererBytes` is the largest renderer RSS in the isolated browser. `peakRendererBytes` is the highest sample since the last checkpoint, polling every second. Short spikes may be missed. The first baseline excludes initial navigation. Elsewhere both fields are null.
- `worstGapMs` is the maximum animation frame interval since the previous reading in that document. Navigation resets the counter. The forced flush and the two frames around it are excluded. These gaps include shader compilation and CPU scheduling. Use [the capture notes](memory-capture.md) to interpret worker, buffer and graphics estimates. Never add these figures to RSS.

For paused scale fixtures and the separate CI allocation limits, see [memory regression checks](memory-budgets.md).
