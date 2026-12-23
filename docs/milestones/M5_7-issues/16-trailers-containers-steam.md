# M5.7-16: Trailers, containers and steam

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: 05, 07.

## Goal

An industrial district looks at work when no truck is passing. Its buildings show their own activity. See "Life in industrial districts" under "M5.7" in the PRD.

## Scope

- Trailers parked at loading docks and containers stacked in yards. Their number follows the building's freight: its jobs filled and its zone's flows, from figures the sim already sends
- The industrial models name where trailers and containers go, as they name smoke spots and parking bays
- Steam from stacks only while the building has jobs filled. M5.5's smoke draws from every stack the models name. It now reads the building's jobs
- All of it is client decoration. The sim does no work for it and no message changes
- Trailers and containers are instanced with the buildings. Steam is the shader effect M5.5 built
- Drawn near the camera only, as street lights are
- Low gets the trailers and containers and no steam, as it has no smoke today
- A building's trailers do not change from frame to frame or with the camera. They follow a hash of the building and its figures, and change when a landing changes the figures
- The far models show nothing of this

## Out of scope

- Forklifts and any animated yard machine, which would need work on every frame
- Trailers that arrive and leave with the drawn trucks
- Stock shown as containers. The city keeps no stock

## Done when

- [ ] Unit tests: a building with no jobs filled has no steam and no trailers, and the counts rise with its freight up to what its model has room for
- [ ] A test that the same building and figures give the same trailers on every frame and after a reload
- [ ] Draw calls and triangles in the street band on the 500,000 city against `frame-budgets.json`, at each preset, in the pull request
- [ ] The look lab's industrial scene is drawn again at every preset, on both backends
- [ ] Browser evidence of a working and an idle factory at each preset, published as an artifact and linked on the pull request

## Notes

Screenshot baselines of industrial buildings move here. Say so in the pull request, with the old and new pictures.
