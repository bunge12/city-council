# M5-30: Every period routed every game day

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 14. GitHub: #569.

## What's wrong now

A job routes one period, so each period is routed every fourth game day (#478). A new bypass takes 8 to 12 game days to take its load, and a new road reads empty in a period for up to four.

## Scope

- Measure first. Time the four periods on one, two and four workers, on the three scale cities, on the development container and at the Low class's speed. Put the figures in the pull request.
- The job builds the trip table once and routes the four periods in parallel, one worker each. Results still land on the tick chosen when the job started (rule 5).
- If four periods do not fit the window on the Low class, route the two peaks every day and midday and night on alternate days. The measurement decides, and the pull request says which.
- Node, a replay and the first server run the periods inline. Record what that costs a server for each scale city.
- The PRD's "Assignment" section, the Cadence row in M5.md and step 8 of the M5 walkthrough change to match the new cadence.

## Out of scope

- A longer window or a lower top speed. Raise them with the project owner if the measurement asks for either.
- Routing only the pairs a change touched, left out in #478

## Done when

- [ ] The same session gives the same hash with one worker, four workers and inline
- [ ] The soak's jobs each land inside the window at 4x
- [ ] `budgets.json` holds the new job, with the reason for each figure that moved
- [ ] The M5 walkthrough runs the days the new cadence needs

## Notes

A machine with fewer than four free cores finishes late, and the step waits at the land tick. The measurement must cover that case before the cadence changes.
