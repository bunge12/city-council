# M5.6-15: The directional T and the cloverleaf

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 12, 13.

## Goal

Two more templates: a directional T where a highway ends on another, and a cloverleaf where two highways cross on different levels. See the template table under "Interchange tool" in the PRD.

## Scope

- **Directional T.** The trumpet's two slip ramps, and two sweeping ramps in place of the loop and the outer ramp. The sweeping ramps cross each other and the through highway, so the template stands on three levels. The generator picks them from the highways' level and refuses where three levels do not exist, for example where the highways are at elevated level 2
- **Cloverleaf.** Two highways crossing on different levels get four loops and four outer ramps. Each loop leaves one highway and joins the other on the same side, and no ramp crosses a highway
- Both use the generator's frame, fit rules and options from issue 12, and the tool's template choice, handles and ramp toggles from issue 13. The trumpet stays the default for a T
- Each loop's radius and each ramp's length come from `interchanges.json`. Their real footprints are worked out and written into the PRD
- Where a template's footprint would run over another interchange's ramps or off the map, the generator refuses with the reason

## Out of scope

- Stacks, turbines and any template the PRD's table does not list
- Collector roads beside the cloverleaf's loops. Each loop joins the highway itself
- Weaving between a loop that joins and the next that leaves. A junction has one delay

## Done when

- [ ] Tests generate and build each template on flat ground at 60, 90 and 120 degrees, at the price `previewPlan` gave, with every item accepted
- [ ] A routing test on each finds all the turns it promises: four for the directional T, eight for the cloverleaf, and the through movements untouched
- [ ] A test finds the clearance between every pair of crossing surfaces at least 6.5 m
- [ ] Tests for the options: a cloverleaf with one loop dropped, a directional T with its ramps moved along the through highway
- [ ] Tests refuse a cloverleaf where the highways share a level, and a directional T with no third level, each with its reason
- [ ] A randomised test over angles and offsets inside the fit rules finds every plan builds
- [ ] A Playwright test drafts a cloverleaf, drops one loop, builds the rest with the sim paused at the cost shown, and switches a T's draft between trumpet and directional T
- [ ] A replay fixture for each template
- [ ] Browser evidence of each draft and each built template at street and district zoom, published as an artifact and linked on the pull request

## Notes

A cloverleaf at 12 m loop radius is far smaller than a real one, which is the point: it fits in a city block or two. Check its eight ramps against `minLength` and the smallest junction angle where a loop leaves just after an outer ramp joins.

Two highways that cross at the same level are not a cloverleaf's case. The generator's reason tells the player to raise one first, which the raise and lower tool does (M5-08).
