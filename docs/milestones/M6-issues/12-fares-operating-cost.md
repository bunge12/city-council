# M6-12: Fares and operating cost

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 09.

## Goal

Riders pay fares, buses and stops cost money to run, and both show in the budget. The player sets the fare. See "M4 Economy" in the PRD.

## Scope

- Two ledger lines: `transitFares`, an income, and `transitOperating`, an expense. The ledger's arrays grow, so a migration places the old lines
- The fare is state, whole cents, set by `SetFare` from 0 to three times the default. The default is in `economy.json`, a placeholder near a US city's adult fare, with its source year
- Fares are charged once a game day from the last landing's bus trips times the fare, in whole dollars, by the exact daily share upkeep uses
- Operating cost is charged on each day's first tick: each running line's buses times `transit.busPerDay`, and each stop's day of its yearly upkeep
- The split reads the fare from the job's copy of state
- The budget panel shows both lines and has a fare control beside the tax sliders. The line panel shows each line's fares, cost and their difference for the month, and a total
- The statistics history's income and expenses include both
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test

## Out of scope

- Fares by line, by distance or by district, and fare-free transit, which are M9
- The corruption premium on buses and stops, which is M9
- Grants and cost sharing for transit

## Done when

- [ ] Unit tests: a month of days adds up to the monthly figure to the dollar, a line that is not running costs nothing for its buses, and a fare of zero earns nothing
- [ ] A test that raising the fare lowers riders, and that low wealth riders leave first
- [ ] A test that a version before this one loads with its ledger lines in place
- [ ] `budget-panel.spec.ts` reads both lines and moves the fare. `e2e/` searched for steps that read the treasury twice on a running city and expect it unchanged, and fixed
- [ ] `pnpm balance` on the standard cities before and after, in the pull request. They have no lines, so only the split's own changes should show
- [ ] Browser evidence: the budget panel and the line panel, on an artifact linked from the pull request

## Notes

A bus's cost a game day and a rider's fare must be set together, since a game day is not a real one. Start from a line that covers about a third of its cost from fares at a healthy load, which is roughly what US systems reported before 2020, and let issue 21 check the figure and tune it.
