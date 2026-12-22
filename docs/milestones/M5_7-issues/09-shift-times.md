# M5.7-09: Shift times for factory and plant commutes

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 05.

## Goal

Industrial streets carry workers when the rest of the city is quiet. Factory and plant jobs get commute times of their own. See "Shifts" under "M5.7" in the PRD.

## Scope

- `periods.share` in `traffic.json` gains commute-out and commute-home shares for industrial jobs, with a real share at midday and at night. Each adds to 1, as the others do. Find a source for shift work in manufacturing, or mark them placeholders
- `tripsOf` spreads a pop's commute over the periods by its workplace: the industrial shares for a job in a factory or a plant, today's for every other job
- `routes.ts` uses the same shares to pick the pops that stand for cars on a pair. It reads the workplace's shares too, so the cars drawn at midday and at night come from the workers who drive then
- The balance file's validation holds the new shares to the same rules as the old
- The commute statistics need no change: a pop's commute time is still its pair's
- Search the sim's tests and `e2e/` for steps that expect a commute volume in a period on a city with industry, and fix them

## Out of scope

- Shifts for shops, offices or services
- A pop's commute time by period. The statistic keeps reading the peak
- A day and night cycle on screen

## Done when

- [ ] Unit tests: a pop working in a factory sends its commutes by the industrial shares, one working in an office by today's, and the day's commutes add up to the same total either way
- [ ] A test that `tripPops` on a pair with factory workers and office workers gives each period's pops in the proportion the trip table gives its cars
- [ ] A sim test: a street that serves only factories carries a larger share of its day's commuters at midday and at night than a street that serves only offices
- [ ] `pnpm balance` on the standard cities against the run before, for average commute and the share of road over capacity at the morning peak, in the pull request
- [ ] Replay fixtures with traffic are recorded again, and the pull request says which

## Notes

This issue shares `trips.ts` with issues 06 and 07, and each records the traffic fixtures again. Whichever lands later rebases.

Midday and night are routed on alternate game days (#569), so a change here shows on the overlay a day or two after a road does at the peaks.

This moves load off the morning peak in industrial cities. M5's scenario of a density 3 district on avenues alone has no industry and should not move. Check it.
