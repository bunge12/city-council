# M5.6-12: The interchange generator: diamond and trumpet

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 02.

## Goal

A function in the sim reads the roads at a point and returns an interchange as a list of plan items: removals of the stretches to cut back, and new roads. It fits the roads the player drew, and it never returns a plan the sim would refuse. See "A template becomes a plan" and "Interchange tool" under "M5.6" in the PRD.

## Scope

- A generator, exported from the sim's entry file, that takes the state, a point and options, and returns either plan items or a refusal with its reason. It can also be given one road that is not built yet and reads it as if it were, so issue 14's offer can draft from a highway the player is still drawing. It is pure, adds nothing to state, and uses only the arithmetic rule 6 allows: no `Math.sin`, `Math.atan2` or `Math.pow`. Angles are compared through dot and cross products
- It reads what meets at the point: which roads are highways, their levels, their directions and the angle between them, and says which templates fit
- **The fit rules.** Both roads are near straight through the template's footprint, and they meet between about 60 and 120 degrees. Outside that the generator refuses with the reason. "Near straight" is a figure in the balance file
- **Diamond.** A highway crossing a street or an avenue on another level gets four one-way ramps. `diamondInterchange` stays what it is: a fixed layout that builds a street, a highway and four ramps on empty ground, which `scale.ts`, the ramp tests, a save test and `e2e/highway-ramps.spec.ts` rely on. A test builds its street and highway, runs the generator at the crossing, and finds the same four ramps, or the pull request says where they differ and why
- **Trumpet.** A highway ending on another gets two slip ramps for the near-side turns, a 270 degree loop and an outer ramp for the two turns that cross the through highway. The plan removes the end of the ending highway back to where the ramps leave it. The crossing ramps take the level the options name. Choosing the level, and the options a player sees, are issue 14
- Each ramp is the highway ramp type, one way, drawn in the direction its traffic goes, and joins the carriageway its traffic uses (M5-32). A two-lane ramp may be a one-way highway if issue 04 has landed
- **Options the generator takes**, for the tool's handles: the template, how far along each road the ramps leave and land, which ramps to keep, the side the loop is on, and under or over
- The lengths a template uses (how far a ramp leaves before the crossing, a loop's radius, the climb between levels) go in a new `packages/sim/balance/interchanges.json`. It holds no prices
- The plan items are the ones plan mode has: a road item and a bulldoze item. `previewPlan` prices the result and lists the buildings it takes, with no change
- The real footprint of each template at 12 m ramps, worked out and written into the PRD in place of its estimates, the trumpet's "about 150 m" included

## Out of scope

- The tool, its hover and its handles, which are issue 13
- The directional T and the cloverleaf, which are issue 15
- Stacks, curved approaches, and templates for empty ground
- Any change to how a junction routes. A full interchange routes as the same ramps drawn by hand would

## Done when

- [ ] Tests generate a diamond and a trumpet on flat ground and build the plan: every item is accepted, at the price `previewPlan` gave
- [ ] The same on a slope near the highway's grade limit and beside water, where the plan either builds or the generator refuses with a reason. It never returns a plan the sim then refuses
- [ ] Tests at 60, 90 and 120 degrees build, and at 45 degrees and on a curved highway refuse with the reason
- [ ] A routing test on each built template finds every turn the template promises, and no route that uses a ramp against its direction or crosses from an off-ramp to an on-ramp at a node
- [ ] Tests for each option: a ramp dropped, the loop on the other side, the ramps moved along a road, the crossing ramps under and over
- [ ] A randomised test over angles, levels and offsets inside the fit rules, by the state's generator, finds every plan builds
- [ ] The generator returns the same items on two runs and across a save and load
- [ ] `diamondInterchange`'s callers untouched. If its lengths have to move for the generator to match, `ramps.json` and the scale cities are recorded again, with the reason
- [ ] The bench times the generator at a point on the 30,000 segment city against the tool's frame, since the tool calls it on hover

## Notes

This is the issue the milestone stands on. Work out each template's geometry on paper against the build rules first: the ramp's 12 m curve, its 47 m climb, the 6.5 m clearance, `minLength`, the smallest angle at a junction, and the rule that nothing but a ramp joins a highway along its length.

The generator runs on the client's read-only copy for the draft. The roads may change between the draft and the build. That is plan mode's problem already, and its rehearsal handles it.

If this grows past one session, land the generator's frame, the fit rules and the diamond first, and the trumpet in a second pull request under the same issue.
