# M6-10: A full line

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 09.

## Goal

A line has a capacity. A line asked to carry more than it can costs its riders more waiting, and some go back to their cars.

## Scope

- A hop's capacity in a period is the buses that pass in it, the period's hours over the wait, times the capacity of a bus
- After a pass, each line's crowding is its fullest hop's riders over capacity in its busiest period
- A line whose crowding is over 1 gains extra wait in state: the wait times a factor that rises with the crowding, by a curve in `traffic.json`. The extra wait is blended into what the line had, by the road volumes' blend share
- The next pass's search adds the extra wait at each boarding of that line
- State keeps each line's crowding and extra wait. Deltas carry them
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test

## Out of scope

- Riders left at the stop. Nobody's trip fails
- Crowding as a discomfort for riders on a line under its capacity
- The panel's marks, which are issue 17

## Done when

- [ ] The scenario test: a line with too few buses fills, its riders fall on the next passes, and the road beside it gets its cars back
- [ ] A test that a line at 90% of capacity gains no extra wait
- [ ] A test that a line near its capacity, left for thirty game days, holds its riders within a tenth from day to day after the first ten
- [ ] A test that adding buses to a full line clears the extra wait within a few landings
- [ ] Replay fixtures recorded again, and the pull request says which

## Notes

The busiest period sets one extra wait for the day, because the split is made once a day. A line that is full only in the morning peak costs its midday riders the same wait. Say so in the line's readout when issue 17 lands.
