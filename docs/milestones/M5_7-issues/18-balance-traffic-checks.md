# M5.7-18: Balance runs and M5's traffic checks again

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 08, 09, 10, 11, 12, 13, 14.

## Goal

With the chain, the trucks and the traffic model in, the game still balances and M5's traffic checks still hold. See "What it costs" under "M5.7" and "The traffic tuning pass" under M5 in the PRD.

## Scope

- `pnpm balance` prints, for each year, the share of raw materials and of goods imported and the loads exported, beside the population, money and traffic figures
- A sixth standard city, or one of the five changed, that has shops and no industrial zoning, so the run shows a city living on imports
- The ten-year runs on the standard cities against the run before M5.7. Tune the rates the milestone added: what a job makes and takes, the import cuts, the new bar part's weight, cars for each truck if its source leaves room, the shift shares, the blend's floor and days, the junction curve, and spill back's figures if it was kept
- The checks to tune against: a city with no industry runs and earns less; a city with only industry lives while its road to the outside does; a balanced city imports and exports little; no standard city that was in surplus ends in deficit without a reason; `industry-lost` is explained again
- M5's traffic checks done again: a town of density 1 has almost no road over capacity; a density 3 district on avenues alone overloads them at the morning peak; a bypass takes a visible share of the load in two or three game days; the average commute of a healthy city of 200,000 is in the range M5 set
- M5.6's two: a roundabout costs a route less delay than the signals it replaced, and a large avenue carries more than the avenue it replaced
- Every placeholder M5.7 added either gets a source or keeps its flag, and the pull request lists which
- Say whether the cadence of a game day stays, and whether the land value and satisfaction thresholds that read congestion need moving now that a truck is two cars

## Out of scope

- New systems or inputs. Only numbers
- The M11 performance pass

## Done when

- [ ] `pnpm balance` prints the trade figures for each standard city, and the pull request has the before and after
- [ ] Every check above passes as a scenario test or is shown in the pull request's figures
- [ ] Every number changed is in the balance files, with a reason in the pull request
- [ ] The PRD records the decisions this issue made
- [ ] A replay gives the same state hash. Fixtures are recorded again where the numbers changed them

## Notes

Use `--set file.path=value` to try numbers without editing files, then commit the ones that hold. Each full run takes about three and a half minutes.

A budget in `budgets.json` moves only with a reason that is not "the runner was slow". If the job's time grew, the reason is in issues 06, 07 and 13.
