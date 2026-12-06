# M5.5-04: The render pipeline and its budget

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 03.

## Goal

The frame goes through a post-processing pipeline at Balanced and High, with a time budget that someone can measure on a real GPU. See "The frame" and "Rules for the look" under "M5.5 Look" in the PRD.

## Scope

- A pipeline, ported from Slop New York: ambient occlusion with a denoiser, filmic tone mapping and one colour grade at Balanced, bloom at High
- The overlays' colours, the tool previews and marks, and the plan layer drawn outside the tone mapping, the colour grade and the ambient occlusion, so a legend's swatch matches its colour on the map at every preset
- Moved out of `lookSlice`: the slice's tone mapping and ambient occlusion now serve every scene
- Low draws in one pass with no post-processing, as now
- A GPU timer: WebGPU timestamp queries, and `EXT_disjoint_timer_query_webgl2` on WebGL 2 where the browser offers it, averaged over a few seconds and shown in the debug panel and the test hook, for the pipeline and for the whole frame
- The budget in `packages/client/src/render/frame-budgets.json`, beside the district band's draw call and triangle budgets: the PRD's proposed 3 ms of GPU time at 1080p on the Balanced reference class with the 500,000 resident city, marked as proposed until measured on that class. The PRD's "sets the real figure in `budgets.json`" changes to `frame-budgets.json`: `budgets.json` is the sim's, and holds what the bench and the soak time
- What CI can hold, also in `frame-budgets.json` and checked by the perf project: render passes, full-screen passes and render target memory at each preset at 1080p, and draw calls and triangles in each band at each preset. Today the file has only the district band at Low. The new figures are estimates with their reasoning in `source`, as that one is
- The first-run benchmark: measure the start view's draw at Balanced before and after on the development container, and scale `PRESET_BENCHMARK`'s thresholds by that ratio until they are measured on the reference classes. Say so in the config's comment

## Out of scope

- Measuring on the reference classes. The close-out asks for that
- Screen space reflections, which are issue 06

## Done when

- [ ] `VISUAL_FEATURES` has ambient occlusion, tone mapping and the colour grade at Balanced, and bloom at High
- [ ] Unit tests for the timer's averaging and for the benchmark's scaled thresholds
- [ ] The perf project holds passes, render target memory, draw calls and triangles at each preset, and they are in the pull request
- [ ] A Playwright check finds a zoning, land value and traffic legend swatch matching its colour on the map at Balanced
- [ ] The PRD's "sets the real figure in `budgets.json`" under "Rules for the look" says `frame-budgets.json`
- [ ] The GPU timer's reading on any GPU anyone has to hand, with the machine named, or a note that none was available
- [ ] The look lab's pictures before and after at each preset on both backends
- [ ] The time from the first frame to the Balanced and High switches on the 500,000 city, before and after

## Notes

A software renderer's frame time says nothing about a GPU, so the GPU timer reads nothing useful in CI. Do not hold a time in CI. Hold the counts.

The ambient occlusion's cost grows with pixels, not with the city. Measure it at 1080p, and say what the pixel ratio cap (`MAX_PIXEL_RATIO`) does to it.

If this grows past one session, land the pipeline first and the timer and the budgets in a second pull request under the same issue.
