# M5.6-14: The same-level T and "Make interchange"

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 04, 09, 12, 13.

## Goal

A highway that ends on another at the same level, which leaves a wide slab of asphalt, becomes a trumpet in one click, and the road tool offers the trumpet at the moment the player would draw the slab. See "Two highways on one level" and "While drawing" under "M5.6" in the PRD.

## Scope

- The generator picks the level of the two ramps that cross the through highway. Under two highways at elevated level 1, a ramp on the ground has 7.5 m between surfaces, and so does one above at elevated level 2. Both pass the 6.5 m clearance
  - Under is the default for elevated highways, since a ramp on the ground costs a third of a raised one and adds no second layer of bridges
  - Over is the default for highways on the ground
  - For highways at elevated level 2 the ramps go under at elevated level 1 or the ground. For a highway in a tunnel the generator refuses with the reason
- The tool shows "Under" and "Over" where both clear, and the side the loop is on. Where one does not clear, for water or another road in the way, it is disabled with the reason. A building in the way is taken and paid for, as by any plan (decided 21 December)
- The cut back: the plan removes the ending highway from the junction to where its ramps leave it. A bulldoze never merges two segments, so the old node stays as a joint between two pieces of the through highway. A joint of two roads is not a junction and has no delay
- A through highway built as a pair of one-way highways works as a single highway does: each ramp joins the carriageway its traffic uses
- The road tool's offer. When a highway being drawn ends on another highway, the preview shows "Make interchange" at the new junction. Taking it opens issue 13's draft with the new highway in it, read by the generator as a road not yet built (issue 12), so the slab is never built. There is no building the junction as it was: see the rule below
- **The rule for new ones**, decided by the project owner on 15 December. A same-level junction of two highways that already stands is left as it is, in saved cities too: it loads, routes and costs a merge as before, and the interchange tool replaces it only when the player clicks it. A new one is not built. `BuildRoad` refuses a highway that would end on another highway at the same level, or cross one there, with a reason that names the interchange tool. A plan's build and `BuildRoadPair` refuse the same way. The PRD has the decision in place of its "Open" paragraph

## Out of scope

- The directional T, which is issue 15 and uses the same levels
- Changing same-level highway junctions in saved cities
- Delay by turn

## Done when

- [x] Tests generate and build the trumpet at a same-level T on the ground, at elevated level 1 and at elevated level 2, under and over where each clears, and find the clearance between every pair of surfaces at least 6.5 m (part 3, `interchange-generator.test.ts`)
- [x] A test finds no junction left where the T was, no delay charged at the joint, and a route for all four turns (part 3)
- [x] A test with a building under the default level's ramp finds the other level offered, and a test with neither clear refuses with the reason (part 3 tests a street part way between levels in the way, on the ground and raised. The project owner decided on 21 December that a building in the way is taken and paid for, as by any plan, and does not stop a level)
- [x] A test of the same T on a through highway made of two one-way highways (part 3)
- [x] Tests for the rule: the refusal with its reason through `BuildRoad`, `BuildRoadPair` and a plan's build, a highway joining another at a merge on its own carriageway still allowed (a 6-lane highway splitting into two one-way highways, a ramp), and an old save with a same-level junction loading and routing as before, with the bulldozer and the upgrade tool still working on its roads (part 1, `same-level-highways.test.ts`)
- [x] A Playwright test draws a highway to another, takes "Make interchange", and builds the draft (part 2, `e2e/make-interchange.spec.ts`)
- [x] A replay fixture with a same-level T replaced by a trumpet (`make-interchange.json`, and `make-interchange-levels.json` over a raised highway and under a pair; a T that stands cannot be built from commands since the rule)
- [x] Browser evidence of the offer, the draft under and over, and the built trumpet, published as an artifact and linked on the pull request (part 3, #924)

## Notes

New same-level junctions are refused, so nothing built from commands may hold one: the outside connections, the scale cities, the M5 walkthrough city and the M5.6 walkthrough city. Search the fixtures before changing the rule. Exit test step 9 needs a same-level T that already stands, so the walkthrough opens that part from a save written before the rule, which also shows that old saves keep theirs. Step 10 then runs through the offer.

The offer is the only way to end one highway on another, and the highway goes in with the draft.

The rule has to tell a T or a crossing from a highway that splits into its two one-way carriageways (issue 04), which also puts three highway segments on one node and stays allowed. Settle how before anything else: by the kinds that meet, or by the angle between them.
