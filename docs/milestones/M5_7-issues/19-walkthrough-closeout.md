# M5.7-19: M5.7 walkthrough, replay fixtures and close-out

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: all.

## Goal

The exit test in M5_7.md passes in CI, the numbers are measured on the scale cities, and the PRD says what M5.7 decided.

## Scope

- `e2e/m5-7-walkthrough.spec.ts` runs steps 1 to 12 of the exit test on the production build, on WebGPU where the browser has an adapter and on WebGL 2, with a screenshot of each step. It becomes the newest milestone's walkthrough in CI and in the deploy run
- The walkthrough cities, built in Node from commands: a town of homes and shops with no industry on an outside connection, the same town with more industry than its shops need, and a district whose avenue is far over capacity
- Steps 13 to 15 hold in CI: the log's replay in Node, a version 52 save that opens, the four scenario tests and the traffic model's sim tests
- Replay fixtures: a town that imports, a town that exports, the road to the outside cut and put back, and one that lands with spill back and turn delays on a jammed junction
- Measured on the three scale cities and recorded under "M5.7 exit numbers" in the PRD:
  - the assignment's work in the job worker against its window at 4x, the first land tick's wait, and the worst land tick
  - the same work on one thread, and its CPU over a game hour
  - a step, mean and worst, against the 20 ms tick
  - the snapshot's size and a game day's deltas
  - the time to open each city, a version 52 save of each included, against the 30 s target
  - frame time, draw calls and triangles in the street band with trucks, trailers and queues, at each preset
  - tab memory against the 500 MB budget
  - `pnpm soak` and `pnpm bench` against the figures as M5.6 closed
- `pnpm balance` on the standard cities, compared with the run before M5.7
- The whole look lab at every preset on both backends, with the industrial scene, on an artifact for the project owner to approve
- The PRD's open questions each have an answer written in: who steers the split between plants and factories, whether spill back stayed, whether delay by turn fitted, and what was sourced
- Update the PRD with every decision M5.7 made, under "M5.7 Goods and trade" and its sections, and tick the M5.7 row in the roadmap
- Update the README's "Where it stands"

## Out of scope

- The freight depot, which is M8
- The M11 performance pass

## Done when

- [ ] The walkthrough passes in CI on the pull request and against the deployed page
- [ ] The M0 to M5.6 walkthroughs pass on both backends, the older ones on WebGPU run locally (#749)
- [ ] Steps 13 to 15 hold
- [ ] Every fixture in the list exists and replays
- [ ] The project owner has approved the look lab on the artifact
- [ ] Every measurement is recorded in the pull request and under "M5.7 exit numbers" in the PRD, and anything over budget has an issue
- [ ] The M5.7 row in the PRD roadmap is ticked and `docs/milestones/M6.md` is opened as the next task

## Notes

The sim keeps running during the walkthrough, and M5.7's steps read trade figures, tax and overlay colours. A landing changes all three once a game day. A step that compares a figure before and after holds the clock, or reads the month's ledger.

Step 3 needs industry to grow within the step. Hold the demand bars, as the M5 walkthrough does for its plan steps.

If the walkthrough takes more than a third of its CI job on software WebGPU, split it across two runners by exit test step rather than raise its limit (CLAUDE.md).
