# M5-14: Assignment at 500,000 residents

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 07, 13.

## Goal

The assignment job finishes inside its window on the 500,000 resident city, on the Low reference class, so the step never waits at 4x. This is the roadmap's "Assignment stays inside its time budget on a 500,000 resident test city", and the first risk in M5.md.

## Scope

- The scale cities gain highways and a few interchanges from issue 07's helper, so the budget is set on cities with the roads the close-out measures
- Measure first: the job's input copy, the trip table, the searches, loading and the BPR step on each scale city, by period, in the pull request
- Then what the PRD lists, as far as the figures need it:
  - long trips route on a coarse graph of arterials and highways, and on local streets only at each end. The coarse graph is derived from the roads and kept current as they change
  - routing again only the pairs a change touched. Every job must give the same output from the same state, whether the host has run jobs before or has just loaded the city, and inline as in a worker (M5.md, "Routing only what changed"). So any route or table one job keeps for the next is state: saved, hashed and in the snapshot, with its size on the 500,000 city recorded. If that is too large, this measure is left out and the pull request says why
  - one pass a job, as issue 13 has it
- The route the coarse graph gives is the route `assignedRoute` gives in issue 25, from the same function
- A budget for the job in `budgets.json`: its worker time on the 500,000 city held under the time between its start and land ticks at 4x, with headroom for the Low class over the development container. Record the ratio used and why
- If it still does not fit, the cadence becomes one period a game day, in rotation, and this issue changes the PRD and M5.md to say so
- Record how much worse each measure makes the answer: the volumes on each scale city against issue 13's full routing, as the largest and mean difference in volume over capacity

## Out of scope

- Changing what assignment computes, beyond the approximations above

## Done when

- [ ] The job's worker time on the 500,000 city is inside its budget in `pnpm bench`, and the step never waits in the soak at 4x on the city of 200,000
- [ ] Every measurement above is in the pull request, with the machine it came from
- [ ] The test from issue 11 still finds worker and inline equal byte for byte, and a save and load between two jobs gives the same next output as a run that never saved
- [ ] A replay gives the same state hash. Fixtures are recorded again where the approximations changed volumes

## Notes

A slow runner takes twice as long as a fast one (CLAUDE.md). The budget holds the job's own work, not wall time on a shared machine, so time it in a fresh process and hold the mean, as the other benches do.
