# M5.6-18: M5.6 walkthrough, replay fixtures and close-out

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: all other M5.6 issues.

## Goal

The M5.6 exit test runs automatically, every template has a replay fixture, the new commands hold their time on the scale cities, the project owner approves the look again, and the milestone is closed.

## Scope

- One Playwright walkthrough, `e2e/m5-6-walkthrough.spec.ts`, that performs exit test steps 1 to 15 in M5_6.md on the WebGPU path and on `?webgl`, on a walkthrough city built in Node from commands
- The walkthrough wired into CI as the newest milestone's, so pull requests run it on both backends and `deploy.yml` walks it against the public address: an entry in `WALKTHROUGHS` and the main runners in `scripts/ci-plan.mjs`, and `NEWEST_MILESTONE = 5.6`. The M5.5 walkthrough becomes an older one, on WebGL 2 on pull requests and on WebGPU nightly
- Step 16: the walkthrough's log replays in Node to the page's hash, and a version 50 save opens at the new widths
- Step 17's sim tests, named in the exit test, pass in CI
- A sim test builds a diamond, a trumpet and a cloverleaf from their generators on the 50,000 resident scale city's highway, where the PRD's exit test puts them, each at the price its plan gave
- A replay fixture for each template: diamond, trumpet under and over, directional T, cloverleaf and roundabout, and one for a custom road type, a widening that takes buildings and a road pair. Most come from their own issues. This issue checks the set is whole and adds what is missing
- The scale checks, on the cities of 50,000, 200,000 and 500,000 residents:
  - the step that applies a widening at the cap, a road pair, a built cloverleaf plan and a `CreateRoadType`, against the 20 ms tick
  - each generator on hover and the upgrade tool's preview, against the tool's frame
  - draw calls and triangles in each band at each preset with roads drawn from slots, against `frame-budgets.json`
  - the time to open each city, a version 50 save of each included, against the 30 s target, and tab memory against the 500 MB budget
  - `pnpm soak` and `pnpm bench` against the figures as M5.5 closed
- `pnpm balance` on the standard cities, compared with the run before M5.6. The widths changed how much fits in a block. Anything that moved by more than a few percent is explained or gets an issue
- The whole look lab at every preset on both backends, with issue 17's two scenes, on an artifact for the project owner to approve
- The PRD's open questions each have an answer written in: same-level highway junctions, narrowing, slot prices, sidewalks and zoning, the cap of 32 types, the junction delays of a street crossing a pair
- Update the PRD with every decision M5.6 made, under "M5.6 Interchange and roundabout tools" and its sections, with "M5.6 exit numbers", and tick the M5.6 row in the roadmap
- Update the README's "Where it stands"

## Out of scope

- Further templates, and tuning the roundabout's delay past what the exit test needs
- The M11 performance pass

## Done when

- [ ] The walkthrough passes in CI on the pull request and against the deployed page
- [ ] The M0 to M5.5 walkthroughs pass on both backends, the older ones on WebGPU run locally (#749)
- [ ] Steps 16 and 17 hold
- [ ] Every fixture in the list exists and replays
- [ ] The project owner has approved the look lab on the artifact
- [ ] Every measurement is recorded in the pull request and under "M5.6 exit numbers" in the PRD, and anything over budget has an issue
- [ ] The M5.6 row in the PRD roadmap is ticked and `docs/milestones/M6.md` is opened as the next task

## Notes

The sim keeps running during the walkthrough, and M5.6's steps read money. Upkeep is charged a day at a time and the budget closes once a month, so a step that compares the treasury before and after a build pauses the sim first, or works out what was charged in between.

The walkthrough builds four interchanges and a roundabout on both backends, and software WebGPU is slow. If it takes more than a third of its CI job, split it across two runners by exit test step rather than raise its limit (CLAUDE.md).

The exit test's traffic claims, the roundabout's delay and the large avenue's commutes, need game days of assignment to show. They are sim tests for that reason, and the walkthrough only looks at the overlay.
