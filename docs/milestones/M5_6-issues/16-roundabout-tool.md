# M5.6-16: The roundabout generator and tool

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 04, 11, 13.

## Goal

The player hovers a ground junction and one click replaces it with a roundabout: a ring of one-way road with each road joined to it. See "Roundabout tool" under "M5.6" in the PRD.

## Scope

- A generator in the sim, exported from its entry file, that takes the state, a junction node and options, and returns plan items or a refusal with its reason. It removes the junction and the end of each road back to the ring, lays the ring as one-way segments running the way traffic keeps right, and joins each road to it. It is pure and uses only the arithmetic rule 6 allows, so the ring is built from the curves `BuildRoad` takes, with no `Math.sin` or `Math.cos`
- It works on a ground junction of three to five roads, none of them a highway, a one-way highway or a highway ramp. Anything else is refused with the reason. One-way roads join the ring in their own direction
- The ring's lane count comes from the widest road that joins: one lane for streets, two with an avenue, three with a large avenue. The ring type is issue 11's
- Options: the radius, from the smallest issue 11 worked out up to a largest in `interchanges.json`, and the lane count
- A tool in the build bar, with a key the keyboard help lists. Hovering a junction that fits shows the ring's outline and the corner lots it takes. A click makes the draft as a plan through issue 13's path, with a handle for the radius and a choice of lanes. The plan panel shows the cost and the buildings taken
- The ring is road, so `previewPlan` clears and prices the corner lots it takes with the rules that exist
- A road can be drawn to the ring afterwards to add an arm, with the ordinary road tool
- Upgrading the ring's lanes afterwards is an ordinary upgrade inside the small class

## Out of scope

- The island's grass, kerb and yield markings, which are issue 17
- Roundabouts on raised or lowered roads, and under a highway
- Turning a roundabout back into a junction. The player bulldozes the ring and redraws the roads

## Done when

- [ ] Tests generate and build a roundabout at a T, a four-way and a five-way junction, with streets, with an avenue among them, and with a one-way among them, at the price `previewPlan` gave
- [ ] A routing test finds every turn the old junction allowed, each taken the right way round the ring
- [ ] Tests refuse a junction of two roads, of six, one with a highway, and one on a raised road, each with its reason
- [ ] A test at the smallest and the largest radius, and one where the ring would cover a building, which is counted and priced
- [ ] A test draws a new street to a built ring and finds it joined as an arm
- [ ] A randomised test over junctions of a grown grid town finds every plan builds or is refused with a reason
- [ ] A Playwright test hovers a four-way junction, drags the radius handle, builds the draft with the sim paused and finds the treasury down by the cost shown
- [ ] A replay fixture with a roundabout built, an arm added and a lane upgrade
- [ ] Browser evidence of the hover, the draft and the built roundabout, published as an artifact and linked on the pull request

## Notes

A circle from quadratic curves is close, not exact, and each curve is tighter in its middle than the circle. On a 12 m radius a 90 degree piece is 0.73 m off the circle and as tight as 8.5 m, which the build check refuses. A 60 degree piece is 0.12 m off and as tight as 10.4 m, and a 45 degree one 0.04 m and 11.1 m, but only 9.4 m long, under `minLength`. Issue 11 sizes the ring type and the smallest radius with this in mind. The ring's joints come without `Math.sin`: add the unit vectors to two points on the circle, scale the sum back to the radius with `Math.sqrt`, and that is the point halfway between them. An arm's node counts as a joint, so check the pieces between arms pass `minLength` at five arms on the smallest ring. If they cannot, five arms need a larger smallest radius, and the tool says so.

The exit test's claims about delay and congestion are issue 11's assignment test, on a ring drawn by hand. This issue's routing test shows the generated ring is the same thing.
