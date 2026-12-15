# M5.6-10: The parallel road tool

Milestone: M5.6 Interchange and roundabout tools. Spec: [M5_6.md](../M5_6.md). Depends on: 03, 09.

## Goal

The player draws one line and gets two parallel roads, with the gap and the directions shown before the click. See "Parallel road tool" under "M5.6" in the PRD. This and issue 09 replace #704.

## Scope

- A switch on the road tool, "Pair", beside the drawing modes in `RoadTray`, with a key the keyboard help lists. It is not a drawing mode of its own: it works with straight and curved. In continuous mode and in the grid it is disabled with the reason
- Four gap presets in the client's tool config, beside the offset guide's: a 2 m median, a 6 m median, 6 cells and 12 cells. A key steps through them
- The preview draws both roads from `parallelPair`, with their direction arrows, the gap in metres or cells, and one combined length and price. The road tool's lot marks show the buildings both roads would take
- A key swaps which side runs forward, and the arrows follow
- If either side would be refused, both turn red and the reason names the side
- A click sends one `BuildRoadPair`. In plan mode the pair is added as two items
- Snapping works on the centre line as it does for one road. A pair drawn to an existing road shows its two T junctions in the preview, and a pair started on the free ends of another carries on from them
- The ground between the two roads is drawn as ground. Check that two junctions 2 m apart do not draw surfaces or kerbs that overlap, and fix the junction surface if they do

## Out of scope

- Planted medians, and a median drawn as anything but ground
- Tapers where a two-way road splits into a pair. The player draws the connectors by hand
- Pairs from the grid tool

## Done when

- [ ] Unit tests for the tool's state: the presets, the swap, the refusal of one side, the plan mode items
- [ ] A Playwright test draws a straight pair of one-ways 12 cells apart, a curved pair with a 6 m median and a street crossing both, checks the arrows run opposite ways, and takes each pair back with one undo
- [ ] A Playwright test draws a pair in plan mode and builds one of its two items
- [ ] Pictures of a street crossing a 2 m median pair at street zoom, with no overlapping surface
- [ ] Browser evidence of the preview for a straight, a curved and a refused pair, and of both pairs built at street and district zoom, published as an artifact and linked on the pull request

## Notes

The tests compare prices and counts with the sim paused, since the treasury moves on its own as game days pass.
