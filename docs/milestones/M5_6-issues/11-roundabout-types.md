# M5.6-11: The roundabout ring, its junction and its delay

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 02, 03.

## Goal

A roundabout is a real ring of one-way road. This issue adds the ring's road types and the junction type its nodes get, so a ring drawn by hand already works: quick when quiet, clogged when overloaded. See "Roundabout tool" under "M5.6" in the PRD.

## Scope

- Three built-in types appended to `roads.json`, one for each lane count, all in the small class, one way and not zonable, as the PRD's "What happens to today's types" gives them: three lanes between a 1.5 m sidewalk and a 1.5 m shoulder, two lanes between a sidewalk and a shoulder, and one lane with a sidewalk, a shoulder and a verge. The sidewalk is on the outside of the ring
- A fourth lane kind, the roundabout lane, which makes a fourth kind of road, roundabout, in issue 02's table, with the ring's speed, capacity a lane, grade and curve radius, each with a source or a placeholder flag. The road builder does not offer it. A ring is never zoned, sidewalk or not
- The smallest roundabout, worked out against the build rules for 12 m streets meeting at right angles, with how much it takes off each corner lot. The PRD's estimate is about 36 m across, from a 12 m radius. A ring is made of quadratic curves, and a quadratic that spans an arc is tighter in its middle than the circle it follows: about 0.92 of the radius for a 45 degree piece and 0.87 for a 60 degree one. A piece must also be at least `minLength`, 10 m. So at the street's 12 m curve radius the smallest ring comes out nearer 40 m across than 36. This issue fixes the ring's curve radius and the smallest size together and writes both into the PRD
- A junction type, roundabout, for a node where a ring segment meets any other road, with its delay in `traffic.json`, with a source or a placeholder flag. The routing graph adds a junction's delay to every edge into its node, so a car pays at each ring node it passes, not once to enter and once to leave: two nodes for the first exit of a four-arm ring, three to go straight on, four for the far turn, and up to six on five arms. The proposal is 2 s a node, so straight on costs 6 s against a signal's 15 s and the longest turn on five arms 12 s. Charging only the edges that enter the ring from an arm is the other choice, and it changes the routing graph, so it is taken only if the first cannot be tuned
- Capacity is lanes times capacity a lane, so a three-lane ring clogs later than a one-lane ring. Nothing else is new in traffic
- No trip starts on a ring, and no lot faces one
- Changing a ring's lane count is an upgrade inside the small class, so it takes no lots and the roundabout stays the same size
- A highway, a one-way highway and a highway ramp may not join a ring. The refusal says so
- The road tool offers the three types, so a ring can be drawn by hand and an arm added to one later
- Issue 03 draws the ring's lanes from its row. The client draws no signals or yield signs of the old kind at a roundabout junction. The island and the yield markings are issue 17
- State keeps its shape and `SNAPSHOT_VERSION` stays

## Out of scope

- The generator and the tool that replace a junction with a ring, which are issue 16
- The island, which is issue 17
- A roundabout on a raised or lowered road, or under a highway

## Done when

- [ ] Tests build a ring by hand from each of the three types and read back lanes, direction, width and price
- [ ] A test gives the junction type at a ring node, and the delay a route pays for each turn through a four-arm and a five-arm ring, every one less than a signal's
- [ ] An assignment test on a four-way junction of streets replaced by a hand-drawn ring: with light traffic the trip through is quicker than through the signals, and with volume past the ring's capacity the ring's segments are over capacity and the trip is slower
- [ ] A test upgrades a one-lane ring to three lanes and finds no cell moved and no building taken
- [ ] A test finds no zoning cells on either side of a ring, and refuses a highway that would join one
- [ ] The smallest roundabout's size and what it takes from each corner, in the pull request and the PRD
- [ ] Replay fixtures move only with the balance stamp
- [ ] `pnpm balance` on the standard cities before and after, which should not move, since no city has a ring

## Notes

The ring was chosen over a flag on the node because its segments have a capacity. That only shows if the delay is small and the capacity is honest. If a one-lane ring carries as much as the signals it replaces at any volume, the numbers are wrong, not the model.

Issue 04 appends three types to the same list. Whichever of the two lands second takes the next ids.

Neither side of a ring is zonable, because only the road kind is zoned and the ring is a kind of its own. The cells of the roads that join it end at the ring's edge like at any junction.
