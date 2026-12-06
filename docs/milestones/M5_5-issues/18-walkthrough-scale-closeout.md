# M5.5-18: M5.5 walkthrough, scale checkpoints and close-out

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: all other M5.5 issues.

## Goal

The M5.5 exit test runs automatically, the look holds up on the three scale cities inside its budgets, the project owner approves the look, and the milestone is closed.

## Scope

- One Playwright walkthrough, `e2e/m5-5-walkthrough.spec.ts`, that performs exit test steps 1 to 13 in M5_5.md on the WebGPU path and on `?webgl`, on a walkthrough city built in Node from commands, reusing the look lab's scenes
- The walkthrough wired into CI as the newest milestone's, so pull requests run it on both backends and `deploy.yml` walks it against the public address. In `scripts/ci-plan.mjs` that is an entry in `WALKTHROUGHS` and the main runners as milestone 5.5, and `NEWEST_MILESTONE = 5.5`. `olderWebglRunner` builds its id from `newest - 1`, which would read `m4.5`, and the self-tests assume whole milestone numbers: fix both
- Screenshots from the walkthrough saved as CI artifacts and published as browser evidence on the pull request
- The whole look lab at every preset on both backends, on an artifact for the project owner to approve
- The scale checkpoints, on the cities of 50,000, 200,000 and 500,000 residents, at Low, Balanced and High: draw calls, triangles, passes and render target memory in each band, frame time in each band, the time from the first frame to each preset's switch, the time to open each city against the 30 s target, and tab memory against the 500 MB budget
- The pipeline's GPU time at 1080p on the 500,000 city from issue 04's timer, reported against its budget and not held (#672), on the Balanced reference class or on any GPU to hand, with the machine named
- `lookSlice` is gone from the client
- Step 14 of the exit test: no M5.5 pull request changed `packages/sim`, and the snapshot and protocol versions and every replay fixture's hash are `main`'s just before the close-out. A fix from #652 or #629 may have moved them, which is not M5.5's
- Update the PRD with every decision M5.5 made, under "M5.5 Look" and "Graphics presets", with "M5.5 exit numbers", and tick the M5.5 row in the roadmap
- Update the README's "Where it stands"

## Out of scope

- Further look work past what the exit test needs
- The M11 performance pass

## Done when

- [ ] The walkthrough passes in CI on the pull request and against the deployed page
- [ ] The M0 to M5 walkthroughs pass on both backends
- [ ] Step 12's type scale lint and contrast tests pass, and step 14 holds
- [ ] The project owner has approved the look lab on the artifact
- [ ] Every measurement is recorded in the pull request and under "M5.5 exit numbers" in the PRD, and anything over budget has an issue
- [ ] The M5.5 row in the PRD roadmap is ticked and `docs/milestones/M5_6.md` is opened as the next task

## Notes

The sim keeps running during the walkthrough. Nothing in M5.5 reads a sim figure, but a building growing or a car moving between two screenshots changes the picture. Pause the sim for a step that compares pictures, and freeze the clock with issue 01's `frozenClock` hook. Free it for the steps that need waves, clouds, smoke and trees to move.

Software WebGPU is slow, and the look adds passes to every frame. If the walkthrough takes more than a third of its CI job on WebGPU, split it across two runners rather than raise its limit (CLAUDE.md).
