# M5.5-01: The look lab

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: M5.

## Goal

Every look change can be judged on the same pictures, before and after, at every preset and on both backends, and the project owner has one place to approve the look. See "M5.5 Look" and "Rules for the look" in the PRD.

## Scope

- About eight scenes, each a city built in Node from commands with a fixed seed, as the walkthrough cities are, except the last, which is loaded from its file, and one or more fixed cameras on each: a downtown block at street level, a street of houses at street level, a mid-rise mixed street, a factory yard, a highway with an elevated stretch, ramps and a tunnel mouth, a shore with a bridge and a slope down to it, a district band view over a mixed district with traffic, and the 50,000 resident scale city from the city band
- An evidence spec, `e2e/look-lab.spec.ts` in the `evidence` project, that opens each scene with the sim paused and draws each camera at Low, Balanced and High, on WebGPU (headed, under `xvfb-run`, since a headless page's screenshots leave out a WebGPU canvas) and on WebGL 2. Pictures go to `test-results/look-lab/<scene>-<camera>-<preset>-<backend>.png`
- A script, `pnpm look`, that runs the lab and writes one HTML contact sheet of the pictures, and with `--before <ref>` builds that commit too and puts each picture beside its counterpart. A look pull request publishes the sheet as its browser evidence
- `VISUAL_FEATURES` entries may say they need WebGPU. `featureOn` takes the backend as well as the preset. The debug panel lists every feature as on, off at this preset, or off on WebGL 2
- The lab also records, for each camera and preset, what CI can count: render passes, full-screen passes, render target memory, draw calls and triangles, read from the renderer after a frame, into `test-results/look-lab/figures.json`
- One clock for everything on screen that moves on its own, in real seconds, never game time: the cars today, and water, clouds, smoke and trees from later issues
- A new test switch field, `frozenClock`, apart from `cheapFrames`, that stands the clock at a fixed time, and a test hook call that freezes or frees it while a page runs. The lab and the walkthroughs, which run with `cheapFrames` off, freeze it to compare pictures and free it to see things move. With `cheapFrames` on (#226, a frame drawn only when something changed) the clock is always frozen, since a ticking uniform would make every frame change
- The spec draws each camera twice and fails if the pictures differ
- The rule for screenshot baselines, written into CONTRIBUTING: a pull request that moves a baseline in `e2e/*-snapshots` shows the old and new pictures in its evidence and names the feature that moved it, and a Low baseline moves only with a feature Low takes

## Out of scope

- Any change to how the city looks. The lab draws today's look, which is the "before" of every later issue
- Pixel comparison against approved pictures. Approval is a person's, and CI's software renderer differs from a GPU

## Done when

- [ ] The lab runs in CI's evidence project and locally with `pnpm look`, and its time on a CI runner is in the pull request. If it takes more than a third of an evidence runner's job, it is split across runners first (`scripts/check-e2e-timeouts.mjs`)
- [ ] Unit tests for `featureOn` with a backend, for the debug panel's list, and for the clock standing still with `frozenClock` on or `cheapFrames` on
- [ ] Each camera drawn twice gives the same picture on both backends
- [ ] The contact sheet of today's look at every preset on both backends is published as an artifact and linked on the pull request
- [ ] `e2e/projects.json` lists the new spec with its seconds

## Notes

The scenes should hold what later issues change: houses with yards, shops at street level, offices and towers with flat roofs, factories and tanks, City Hall, a building under construction, parked and moving traffic, water, trees and slopes. Building them from commands, as `e2e/m5-walkthrough-city.ts` does, keeps them valid whatever later changes the sim makes, and lets the M5.5 walkthrough reuse them.

The cars on screen run on real seconds. Pausing the sim stops them, but where they stand depends on when they spawned. In the lab their spawns read the frozen clock.
