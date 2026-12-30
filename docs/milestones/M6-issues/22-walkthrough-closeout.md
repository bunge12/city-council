# M6-22: M6 walkthrough, replay fixtures and close-out

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: all.

## Goal

The exit test in M6.md passes in CI, the numbers are measured on the scale cities, and the PRD says what M6 decided.

## Scope

- `e2e/m6-walkthrough.spec.ts` runs steps 1 to 14 of the exit test on the production build, on WebGPU where the browser has an adapter and on WebGL 2, with a screenshot of each step. It becomes the newest milestone's walkthrough in CI and in the deploy run, and `NEWEST_MILESTONE` in `scripts/ci-plan.mjs` moves to 6
- The walkthrough town, built in Node from commands: homes, offices and shops, and one avenue between them over capacity in the morning peak. Steps that compare figures hold the clock and wait for a landing whose job started after the change
- Steps 15 to 17 hold in CI: the log's replay in Node, a version 60 save that opens, the scenario tests and the three ways to run the job
- Replay fixtures: a town with a line beside a jammed road, the same line with too few buses, a town with bike lanes, one where a stop's road is bulldozed and put back, and one with a station where riders change lines
- Measured on the three scale cities with their bus networks and recorded under "M6 exit numbers" in the PRD:
  - the assignment's work in the job worker against its window at 4x, the first land tick's wait, and the worst land tick
  - the same work on one thread, and its CPU over a game hour
  - a step, mean and worst, against the 20 ms tick
  - the snapshot's size and a game day's deltas
  - the time to open each city, a version 60 save of each included, against the 30 s target
  - draw calls and triangles in the street band with buses, pedestrians and cyclists, at each preset
  - tab memory against the 500 MB budget
  - `pnpm soak` and `pnpm bench` against the figures as M5.7 closed, by CPU model from the `budget-history` branch
- The share of trips by each mode on the three cities
- The whole look lab at every preset on both backends, with a scene of a bus street, on an artifact for the project owner to approve
- The PRD's open points each have an answer written in: what was sourced, whether cycling kept its segment figures, and whether the job kept its window
- Update the PRD with every decision M6 made, under "M6 Public transport: buses" and its sections, and tick the M6 row in the roadmap
- Update the README's "Where it stands"

## Out of scope

- Rail, which is M7
- The M11 performance pass

## Done when

- [ ] The walkthrough passes in CI on the pull request and against the deployed page
- [ ] The M0 to M5.7 walkthroughs pass on both backends, the older ones on WebGPU run locally or from the nightly
- [ ] The replay fixtures hold their hashes
- [ ] "M6 exit numbers" is in the PRD with every figure above
- [ ] The look lab artifact is approved
- [ ] Every M6 issue is closed or has a line in the PRD saying where it went

## Notes

Split it as M5.7's close-out was: the fixtures, then the walkthrough, then the documents with the look lab.

Software WebGPU took 7.9 minutes for M5.7's walkthrough, so give each backend a runner of its own.
