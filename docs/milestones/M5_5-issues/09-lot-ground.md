# M5.5-09: Lot ground and yard trees

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 07, 08.

## Goal

No building stands on bare grass. A house has a lawn, a driveway and a fence, a shop a parking lot, a factory a concrete yard, and the ground between them has verges and plazas. Low takes the lot ground, which costs little. See "The ground" under "M5.5 Look" in the PRD.

## Scope

- House lots, for every residential type at density 1 and 2: a lawn, a driveway from the road to a garage or a parking pad, a path to the door, a fence or a hedge round the back yard, and one to three yard trees, from issue 08's tree model
- The other lots: asphalt with painted parking bays for shops and offices, concrete yards for factories, paved forecourts for towers and plazas where a lot is wide enough, and grass verges where the lot meets the sidewalk
- The ground is part of each building's model, from its lot and type, drawn by the theme's generators, so it comes and goes with the building and its levels of detail
- Placement by a hash of the seed and the building's id, never `Math.random`, so every player sees the same yard
- Lot ground at Low in flat colours. Fences, hedges and yard trees at Balanced and High, in the street band
- Moved out of `lookSlice`: the slice's house lots now serve every house

## Out of scope

- House walls and roofs, which are issue 12. Parked cars, which are issue 10

## Done when

- [ ] `VISUAL_FEATURES` has the lot ground at Low, and fences, hedges and yard trees at Balanced
- [ ] Unit tests that every building type has lot ground, that a driveway meets the road the lot faces, and that the same building gets the same yard twice
- [ ] The look lab's pictures before and after at each preset on both backends
- [ ] The buildings baselines that moved, with the reason
- [ ] Draw calls, triangles and tab memory in each band on the 500,000 city at Low and Balanced, against `main`'s, and at Low inside `frame-budgets.json`, since Low takes the lot ground

## Notes

A through-lot (M2-14, C3 and I3 only) fronts both its roads. Give its parking or yard an entrance from each.
