# M5.5-10: Street trees, street props and cars

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 07, 09.

## Goal

The sidewalks have trees, lamp posts and hydrants, cars are parked in driveways, bays and along the kerb, and every car, parked or driving, has paint and glass that catch the sky. See "The ground" and "Life" under "M5.5 Look" in the PRD.

## Scope

- Street trees, from issue 08's tree model, along the sidewalks of streets and avenues at a spacing in the render config
- Hydrants, new, and the traffic lights and yield signs of `roadProps` in the new materials
- Lamp posts (`ROADS.lamps`, #151) stay as they are at every preset, and take the new materials at Balanced and High
- Parked cars in driveways, in parking bays and along the kerb of streets, by a share of spaces in the render config, placed by a hash of the seed and the lot or segment, never `Math.random`
- Car paint and glass, ported, on parked cars and on M5's traffic, with a palette of paint colours in `palettes.json`
- Props and parked cars in the street band only, at Balanced and denser at High
- Moved out of `lookSlice`: the slice's street tree and parked car now serve every street

## Out of scope

- Trees that sway, which is issue 15
- Any change to how traffic moves, which is M5's

## Done when

- [ ] `VISUAL_FEATURES` has street trees, hydrants and parked cars at Balanced, and the denser props at High. The lamps are drawn at Low as before
- [ ] Unit tests that props keep clear of junctions, driveways and crossings, and that the same street gets the same props twice
- [ ] The look lab's pictures before and after at each preset on both backends
- [ ] Draw calls, triangles and frame figures in the street band on the 500,000 city at Balanced and High, against `main`'s

## Notes

Parked cars are decoration, not traffic. They come from the lots and the roads, not the assignment, and change nothing a player can read.
