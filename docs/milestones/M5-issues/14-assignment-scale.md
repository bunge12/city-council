# M5-14: Assignment at 500,000 residents

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

The assignment job finishes inside its window on the 500,000 resident city, on the Low reference class, so the step never waits at 4x. This is the roadmap's "Assignment stays inside its time budget on a 500,000 resident test city", and the first risk in M5.md.

## Scope

- Measure first: the job's input copy, trip table, searches, loading and BPR on each scale city, by period, in the pull request
- Then the PRD's three measures, as far as the figures need them:
  - long trips route on a coarse graph of arterials and highways, and on local streets only at each end. The coarse graph is derived from the road graph and kept current as roads change
  - only the pairs a road change, a new line or a shifted pop touched are routed again, and the rest keep last job's routes and add their volumes as before
  - the job's cost stays one pass a period
- A budget for the job in `budgets.json`: its worker time on the 500,000 city held under the time between its start and land ticks at 4x, with headroom for the Low class over the development container. Record the ratio used and why
- If it still does not fit, the cadence becomes one period a game day, in rotation, and this issue changes the PRD and M5.md to say so
- Record how much worse each measure makes the answer: the volumes on each scale city against issue 13's full routing, as the largest and mean difference in volume over capacity

## Out of scope

- Changing what assignment computes, beyond the approximations above

## Done when

- [ ] The job's worker time on the 500,000 city is inside its budget in `pnpm bench`, and the step never waits in the soak at 4x on the city of 200,000
- [ ] Every measurement above is in the pull request, with the machine it came from
- [ ] The test from issue 11 still finds worker and inline equal byte for byte
- [ ] A replay gives the same state hash. Fixtures are recorded again where the approximations changed volumes

## Notes

A slow runner takes twice as long as a fast one (CLAUDE.md). The budget holds the job's own work, not wall time on a shared machine, so time it in a fresh process and hold the mean, as the other benches do.
