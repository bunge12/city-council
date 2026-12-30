# M6-21: Balance runs and sources

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 07 to 13, 23.

## Goal

The new numbers have sources where one exists, the standard cities still work, and M5's and M5.7's traffic checks hold with four modes.

## Scope

- Sources for the placeholders: a value of time by income, walking and cycling speeds, the cycling weight and comfort penalties, the 5 km range, the walk to a stop and to a station, a bus's capacity and dwell, a station's price, operating cost for each bus hour, the fare, and parking search times. Each gets its source and year in the file or keeps its placeholder flag with a note on what was tried
- `pnpm balance` on the standard cities for ten game years, against the run before M6
- A standard city with buses: one of the standard cities gains a scripted bus network at a set population, so the balance script covers fares and operating cost
- Tuning, in this order: the split's sharpness and the parking curve until the shares on foot and by bike have the right shape with no lanes built, as issue 07's notes describe, and sit inside the range that cities of different kinds report, from car-built suburbs to dense old centres, with the table of those cities in the pull request, then the fare and the cost of a bus until a well used line covers about a third of its cost, then land value's points
- M5's and M5.7's traffic checks again: the bypass, the overloaded avenue, routing that settles, spill back and the jammed junction, each with the split on
- A check that buses loading no road is safe: the cars' worth the 500,000 city's network would add to its busiest segment, as a share of its volume
- A table in the pull request of every number changed, from and to

## Out of scope

- New mechanics
- The exit numbers, which are issue 22

## Done when

- [ ] Every number M6 added has a source or a placeholder flag and a note
- [ ] The standard cities end ten years within a tenth of their population before M6, or the pull request says why not
- [ ] The standard city with buses runs its lines without the treasury falling year on year
- [ ] A segment's load on the 500,000 city still moves less from day to day than it did before M5.7-10
- [ ] Replay fixtures recorded again once, and the pull request says which

## Notes

The container cannot reach every source. Where a page is blocked, name it in the note so the next person can check it.

The PRD says the cycling weight, the penalties and the 5 km range are starting guesses that need a source before balancing. This is where that is owed.
