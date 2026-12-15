# M5.6-17: Islands, gores and markings

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 03, 13, 14, 15, 16.

## Goal

An interchange and a roundabout look like one: a planted island in the ring with yield markings at each arm, and painted gores where a ramp leaves or joins a highway. M5.5 left these out so they would be drawn once (M5.5-07). See "The island" under "Roundabout tool" in the PRD.

## Scope

- The island. The client finds a closed ring of roundabout segments and fills its middle with grass and a kerb, in M5.5's ground materials. A large island gets trees, placed by a hash of the seed and the ring's nodes, never `Math.random`
- Yield markings and a yield sign where each road joins a ring, from the sim's junction type. Arrows on the ring's lanes show the way round
- Gores. Where a highway ramp or a one-way highway leaves or joins a highway at a merge, the wedge between the two surfaces is painted with chevrons, and the edge lines follow each road
- The ground inside a loop ramp and between a ramp and its highway is drawn as ground, with M5.5's terrain cover, and nothing grows there that the sim does not know about
- Ramps on a second level, their pillars and their decks carry M5.5's bridge materials, checked on a trumpet and a directional T
- All of it is derived from the roads the sim holds. Nothing is added to state, and a ring or a gore drawn by hand looks the same as one from a template
- At Balanced and High. Low draws the island as flat grass and the gore as flat paint
- Entries in `VISUAL_FEATURES` for what a preset turns on
- Two scenes added to the look lab: an interchange and a roundabout, each at street and district zoom

## Out of scope

- Landscaping a player places. The island is drawn, not built
- Signs with place names, and lighting on ramps beyond the lamp posts roads already have
- Any change to how a ring or a ramp routes

## Done when

- [ ] Unit tests find the island of a ring with three, four and five arms, of a ring with one segment bulldozed (no island), and the gore at a ramp leaving and at one joining
- [ ] Unit tests place an island's trees the same way twice from the same seed
- [ ] The look lab's two new scenes at each preset on both backends, and the roads baselines that moved, with the reason
- [ ] Draw calls and triangles in each band on the 500,000 city against `main`'s, inside `frame-budgets.json`
- [ ] With `frozenClock` on, two frames a second apart are the same picture
- [ ] Browser evidence published as an artifact and linked on the pull request

## Notes

A ring is found from the road types, not from a record of the template that made it, because there is none. A ring the player has cut open is an ordinary curved one-way and gets no island.

The gore sits where two road surfaces overlap near a merge. Issue 03's junction surfaces already cover that ground. The gore is paint on top, not new geometry under it.
