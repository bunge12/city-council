# M5-22: Balance check and the traffic tuning pass

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 14, 15, 16, 17, 29, 30.

## Goal

Traffic makes a game: roads carry a town of houses, a dense district overloads its avenues as the PRD intends, a bypass helps, and the feedback into demand, land value and tax is felt without stalling the city. See "M5 Traffic" and "Balance check and the first tuning pass" in the PRD.

## Scope

- `pnpm balance` prints each year's average commute, the share of road length over capacity at the morning peak, and freight delay, beside the population and money figures
- Tune `traffic.json`, the capacities in `roads.json`, and the new weights in `demand.json`, `pops.json`, `landvalue.json` and `economy.json` against these checks: a town of density 1 has almost no road over capacity; a density 3 district on avenues alone overloads them at the morning peak; a bypass takes a visible share of the load; the average commute of a healthy city of 200,000 is in the range real cities of that size report, with the source; the residential bar falls with commutes but does not stall a city that adds roads, with the `commute` part and satisfaction's commute input tuned together, since both move the bar
- The three scenario tests from the M5 exit test
- Say whether the assignment's cadence of a game day and its blend share stay

## Out of scope

- New systems or inputs. Only numbers

## Done when

- [ ] `pnpm balance` prints the traffic figures for each standard city, and the pull request has the before and after
- [ ] The three scenario tests pass
- [ ] Every number changed is in the balance files, with a reason in the pull request
- [ ] The PRD records the decisions this issue made
- [ ] A replay gives the same state hash. Fixtures are recorded again where the numbers changed them

## Notes

Use `--set file.path=value` to try numbers without editing files, then commit the ones that hold.
