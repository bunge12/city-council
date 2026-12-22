# M5.7-06: The daily balance

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 05.

## Goal

Once a game day the sim works out what the city makes, uses, imports and exports, local supply first. See "Local first, then trade" under "M5.7" in the PRD.

## Scope

- Rates in `traffic.json`, in truck loads a day: raw materials a plant job makes, raw materials a factory job takes, goods a factory job makes and goods a shop job takes. A factory job's goods are today's `freightPerJob.factory`. The rest are placeholders, set so a city with the scale cities' job mix is near balance
- A pure function in the sim, run in the assignment job on the copy the job already takes, by traffic zone and in this order:
  1. Each zone of factories takes raw materials from the nearest zones of plants by drive, as shopping picks its shops: the nearest `destinationsPerOrigin`, weighted by what each makes and job matching's weight for the drive
  2. A zone of plants asked for more than it makes cuts every taker by the same ratio. Raw materials no factory takes are exported. Raw materials no plant supplies are imported
  3. A factory makes goods in proportion to the raw materials it got, local and imported
  4. Each zone of shops takes goods from the nearest zones of factories, the same way, and the same cut applies
  5. Goods no shop takes are exported. Goods no factory supplies are imported
- A flow goes no further than freight's longest drive in `sparse`. A supplier past it is not a supplier, and the need is imported. Exports and imports have no longest drive, as freight to outside has none today
- Where a need is split over suppliers, each share is rounded to a whole thousandth and the largest share takes the remainder, ties by zone id, so the shares add up to the need exactly
- Jobs here are people working, as in the trip table, so an empty factory makes nothing
- A zone whose road reaches no outside connection neither imports nor exports. A need nothing local meets is unmet, and what nothing local takes is unsold. Both are counted apart, by zone. A factory there makes goods from the raw materials it got, and the balance does not go back to cut them when shops take less: the goods are unsold and earn nothing in issue 14. A plant there is the same
- Every figure is in whole thousandths of a load, so every host gives the same bytes
- State keeps the last landing's figures by traffic zone: raw materials and goods made, taken locally, imported, exported, unmet and unsold, and the city's totals. They land with the job's last part, as the shop trips do. `SNAPSHOT_VERSION` goes up, with a migration that leaves them empty and a test. Deltas carry them, and `PROTOCOL_VERSION` moves if they change the message
- The statistics history gains two series, the share of raw materials and of goods imported, as whole thousandths. They are state, so they are in this issue's bump and migration. Issue 17 draws them
- The grower's choice: on an industrial lot it builds a plant when the share of raw materials imported is higher than the share of goods imported by a margin, and a factory when it is lower by the margin. It also builds a factory when the city exports raw materials and imports none, so a city heavy with plants grows factories, as the PRD asks. In between it keeps the kind it built last, which is one more field in state, in this issue's bump. With no landing yet it builds factories. The margin is in `buildings.json`. No random draw
- The three scale cities are recorded again with plants and the balance in them

## Out of scope

- Turning the flows into freight trips, which is issue 07. The trip table still makes freight as it did
- What imports cost and what the demand bar reads, which are issue 14
- Stocks, prices, and a second round that sends a far plant's surplus to a factory that imported

## Done when

- [ ] Unit tests on hand-built zones: a factory beside a plant imports nothing, a factory alone imports everything, a plant alone exports everything, two factories share a plant too small for both by the same ratio, and a zone with no road outside trades nothing
- [ ] A test that what is made, plus imports, equals what is taken plus exports plus what is unsold, and that every need is what was taken plus what is unmet, for each of the two things, exactly
- [ ] Unit tests for a town with no road outside: shops with no factory have their whole need unmet, and a factory with more goods than the shops take has the rest unsold
- [ ] A test that the job gives the same bytes in a worker and inline
- [ ] A grower test: a town of shops and factories grows plants until the raw materials imported fall, and the split holds steady over ten game years with no flip from month to month
- [ ] A grower test: a town with far more plants than its factories need builds factories next
- [ ] A migration test opens a version 52 save with empty figures, and the first landing fills them
- [ ] The balance's time in the job on the 500,000 city, and the job's whole time against its window, in the pull request
- [ ] The scale cities open inside the 30 s target, and `pnpm bench` and `pnpm soak` against `main`'s

## Notes

One pass, no solver. A factory can import while a plant across the city exports. The spec accepts that for a result that is exact and the same on every host.

"Nothing is stored" in the PRD means no stock is carried from one day to the next. The figures in state are flows of the last day routed.

If this grows past one session, land the balance and its figures in state first, and the grower's choice with the scale cities in a second pull request under the same issue.
