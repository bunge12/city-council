# M5.5-04: The render pipeline and its budget

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 03.

## Goal

The frame goes through a post-processing pipeline at Balanced and High, with reflections at High, and a time budget that someone can measure on a real GPU. See "The frame" and "Rules for the look" under "M5.5 Look" in the PRD.

## Scope

- A pipeline, ported from Slop New York: ambient occlusion with a denoiser, filmic tone mapping and one colour grade at Balanced, bloom at High
- Screen space reflections, ported, at High on WebGPU only. Glass, water and wet-looking surfaces read them through their roughness, and where the screen has no data the sky's environment fills in. Their steps and range in the render config
- Low draws in one pass with no post-processing, as now
- A GPU timer: WebGPU timestamp queries, and `EXT_disjoint_timer_query_webgl2` on WebGL 2 where the browser offers it, averaged over a few seconds and shown in the debug panel and the test hook, for the pipeline and for the whole frame
- The budget in `packages/client/src/render/frame-budgets.json`, beside the draw call and triangle budgets: the PRD's proposed 3 ms of GPU time at 1080p on the Balanced reference class with the 500,000 resident city, marked as proposed until measured on that class. The PRD's "sets the real figure in `budgets.json`" changes to `frame-budgets.json`: `budgets.json` is the sim's, and holds what the bench and the soak time
- What CI can hold, also in `frame-budgets.json` and checked by the perf project: render passes, full-screen passes and render target memory at each preset at 1080p
- The first-run benchmark: measure the start view's draw at Balanced before and after on the development container, and scale `PRESET_BENCHMARK`'s thresholds by that ratio until they are measured on the reference classes. Say so in the config's comment

## Out of scope

- Measuring on the reference classes. The close-out asks for that
- Planar reflections, and reflections at Balanced

## Done when

- [ ] `VISUAL_FEATURES` has ambient occlusion, tone mapping and the colour grade at Balanced, bloom at High, and reflections at High needing WebGPU
- [ ] Unit tests for the timer's averaging and for the benchmark's scaled thresholds
- [ ] The perf project holds passes and render target memory at each preset, and they are in the pull request
- [ ] The GPU timer's reading on any GPU anyone has to hand, with the machine named, or a note that none was available
- [ ] The look lab's pictures before and after at each preset on both backends, and at High on WebGL 2 with reflections off
- [ ] The time from the first frame to the Balanced and High switches on the 500,000 city, before and after

## Notes

A software renderer's frame time says nothing about a GPU, so the GPU timer reads nothing useful in CI. Do not hold a time in CI. Hold the counts.

The ambient occlusion's cost grows with pixels, not with the city. Measure it at 1080p, and say what the pixel ratio cap (`MAX_PIXEL_RATIO`) does to it.

If this grows past one session, land the pipeline, the timer and the budget first, and reflections in a second pull request under the same issue.
