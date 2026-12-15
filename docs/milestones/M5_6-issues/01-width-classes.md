# M5.6-01: Width classes and slots

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: M5.5.

## Goal

Every road is 12 m, 18 m or 24 m wide, and each built-in type is a row of 3 m slots in `roads.json`. Saved cities open at the new widths. See "Road widths and the road builder" under "M5.6" in the PRD.

## Scope

- Three width classes in `roads.json`: small 12 m with 4 slots, medium 18 m with 6, large 24 m with 8
- The slot kinds: lane, highway lane, highway ramp lane, sidewalk, shoulder, median, parking and verge. A slot is 3 m. Sidewalk, shoulder, median and verge also come as a 1.5 m half, and two halves fill one slot. Each of the three lane kinds carries a direction
- A road's lanes are all of one lane kind, and that kind makes it a road, a highway or a highway ramp. The built-in highway's six lanes are highway lanes and the ramp's one is a highway ramp lane
- Each built-in type gets a `class` and a `slots` row, as the PRD's table "What happens to today's types" gives them: street and one-way become 12 m, the avenue stays 18 m, the highway becomes 24 m with a median, the highway ramp becomes 12 m
- A check, run when the balance loads and exported for the builder, that a row is valid: at least one lane, every lane of the same lane kind, the lanes of one direction together with traffic keeping right, and the row filling its class exactly. A test holds every built-in row to it, and holds each row's lane count to the type's `lanes` and `oneWay`
- A type's width comes from its class. The per-type `width` goes, and everything that read it reads the class: build checks, cells, the grid's spacing, demolition by area, bridge decks, the clearing strip under an elevated road, road noise
- `SNAPSHOT_VERSION` goes from 50 to 51, with a migration and its test. Cells start at the road's edge, so the lots beside streets and one-ways move out with it, once and free. Highways get narrower and are not zoned, so nothing beside them moves
- Before the migration is written, count on the three scale cities and the M3, M4 and M5 walkthrough cities how many buildings have a lot that cannot be relaid: on another road's cells, on water, on ground too steep, or overlapping the strip behind it in a block sized for the old width. Count too what the wider surfaces themselves cover: a one-way and a highway ramp each grow from 8 m to 12 m, and an elevated one clears a wider strip under it, so a ramp can now touch a building or the ramp beside it. Put the counts in the pull request. If more than about 1 building in 100 would go on any of them, stop and raise it with the project owner
- A building whose lot cannot be relaid is removed by the migration at no charge. Its people move as they do after a bulldoze, without the satisfaction penalty. The city gets one note on opening that says how many buildings went and why
- `diamondInterchange` still builds with 12 m ramps, or its lengths in `DIAMOND` move until it does
- Every replay fixture under `packages/sim/test/fixtures/replay`, the three scale cities and the balance runs are recorded again. The versioned saves under `fixtures/snapshots` (`v1.json` to `v50.json`) are what the migration tests read, so they stay byte for byte. A `v51.json` is added, and only what a test expects after migrating may move. The roads, cells and buildings baselines move. The pull request shows old and new pictures and says the widths moved them
- CONTRIBUTING's rule that a Low baseline moves only with a look feature Low takes gets its exception: a change to road geometry moves every preset's
- PRD: the road type table under "M1 Road networks", the sidewalk widths under "Sidewalks and street lights", and anything else that quotes a width

## Out of scope

- Working lanes, capacity, price and upkeep out from the slots, which is issue 02. The per-type numbers stay here
- Drawing roads from their slots, which is issue 03. Here the renderer draws each type as it does now, at its new width
- Custom types, the builder and the new built-in types

## Done when

- [ ] Unit tests for the row check: each rule broken once, a row with an odd number of halves, which cannot fill its class, and every built-in row passing. Halves need not sit side by side: the highway and the highway ramp have one at each end
- [ ] Tests read each built-in type's width from its class, on the ground and on a bridge
- [ ] A migration test opens a version 50 save of a grown grid town, finds its streets 12 m wide, every building either on its ground or gone with its people rehoused, no building on another's cells, and the note's count right
- [ ] The count of buildings the migration removes on each scale city and walkthrough city, in the pull request
- [ ] The scale cities open inside the 30 s target with the migration run, and the time is in the pull request
- [ ] `pnpm bench` and `pnpm soak` against `main`'s, since a wider street changes how many cells a city has
- [ ] The M0 to M5.5 walkthroughs pass on both backends, the older ones on WebGPU run locally (#749)
- [ ] `e2e/` searched for steps that expect a width, a cell count or an exact population on a city the widths changed, and fixed

## Notes

This is the one issue that nothing else runs beside. It changes little code and nearly every recorded file, so any branch open at the same time would have to record its fixtures twice.

The scale cities are generated by `packages/sim/src/scale.ts` and then grown. A wider street leaves fewer cells in a block, so the cities of 50,000, 200,000 and 500,000 residents may come out smaller. If one misses its population by more than a few percent, enlarge its network in the generator, do not tune growth.

The avenue keeps its 18 m, so an avenue grid in a saved city does not move.

If this grows past one session, land the slots, the classes and the row check first with the widths unchanged, and the widths with their migration and the recorded files in a second pull request under the same issue.
