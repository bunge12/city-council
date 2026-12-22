# M5.7-14: Money and demand

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 07.

## Goal

A shortage costs money and never closes a building. Imports cut what a factory and a shop earn, exports earn what output earns today, and the industrial bar rises with what the city imports. See "What it does to money and demand" under "M5.7" in the PRD.

## Scope

- A factory's output is cut on the share of its raw materials that is imported, by a rate in `economy.json`: at the rate 0.3, a factory that imports everything makes 70% of its output's value. A placeholder
- A shop's sales are cut the same way on the share of its goods that is imported, by a rate of its own
- In a city with no road outside, a need that is unmet is cut as an imported one is, so cutting the road never raises what a shop or a factory earns. Goods and raw materials that are unsold earn nothing
- A plant's output is `outputPerJob.industrial` for each job filled, as a factory's is, with no cut, since it takes nothing in
- Exports earn what output earns today. A factory whose road reaches no outside connection earned nothing before. It now earns on what local shops take
- The figures are by traffic zone, from issue 06's balance in state, as sales and output are today
- The industrial bar's `goodsNeeded` part goes, with `factoryJobsPerShopJob` in `demand.json`, which only it reads, and its validation. A new part rises with the goods and the raw materials the city imports, each as a share of what the city uses, with a weight in `demand.json`
- `outsideRoute` stays: the industrial bar is still nothing while no road the player built reaches outside. It sums the bar's other parts by name in its tax branch, so the new part's name goes there too
- The bar's parts are named in state, so `SNAPSHOT_VERSION` goes up, with a migration that drops the old part and starts the new one at nothing, and a test
- Freight delay cuts output and demand as it does today, on the figure issue 07 widened to inbound freight
- The bar's tooltip names the new part. The top figures and the client's tests that name `goodsNeeded` follow
- A note for a city saved before this issue, shown once on its first opening after the migration: its factories now need raw materials and import them until plants grow, and imports cost a share of output
- The business tax lines of the budget panel need no new line. The building's tax readout says how much the imports took

## Out of scope

- A tariff, a price for imports, or money paid at the connection
- Closing or abandoning a building for want of supply
- Tuning the rates, which is issue 18. They land here at values the standard cities survive

## Done when

- [ ] Unit tests: a factory importing none, half and all of its raw materials, and a shop the same for goods
- [ ] The four scenario tests of the exit test: a town with shops and no industry imports all its goods and its industrial bar is up; zoning industry lowers the imports and raises tax; a town with more industry than its shops need exports the surplus; cutting the road to the outside stops both and closes no building
- [ ] A migration test opens a save from before with the new part at nothing, and the note shows once
- [ ] A test that cutting a town's road to the outside does not raise any shop's sales or any factory's output
- [ ] `pnpm balance` on the standard cities against the run before, in the pull request. No city that was in surplus ends in deficit, or the rates come down until none does
- [ ] `e2e/` searched for steps that read the industrial bar, a business tax or the treasury on a running city, and fixed
- [ ] Replay fixtures are recorded again where the numbers moved them, and the pull request says which

## Notes

`goodsNeeded` counted factory jobs against shop jobs. The new part reads what the city really brings in, so a city with factories and no plants still pulls industry, for plants.

A city with no industry runs on imports and earns less. A city with only industry lives off exports and its road to the outside. Both must stay playable.
