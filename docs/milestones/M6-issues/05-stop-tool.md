# M6-05: The stop tool and the bulldozer

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 03.

## Goal

The player places a stop with a click and removes it with the bulldozer. See "Removing things" in the PRD.

## Scope

- A stop tool in the build dock, with a key. Moving over a road shows a ghost stop at the snapped point and a readout with the road's name and the price. A click sends `PlaceStop`. A refusal shows the sim's reason
- A stop is drawn as a sign and a shelter on the sidewalk, and a matching sign across the road on a two-way road. Low draws the sign alone
- Stops are a target kind in `BULLDOZE_TARGETS`. The tag says the stop's lines and "Can't be undone", and a click sends `RemoveStop`. A drag that starts on a stop collects stops
- Its place in `PICK_ORDER` is after raised decks and before buildings: a stop is small and stands in front of a building, so where the pointer is on its box the player means the stop
- The road bulldozer's tag counts the stops a road takes with it, and they are marked with the road
- A stop's hover readout outside the bulldozer says the road it serves and its lines. Riders join in issue 17
- An interface sound for placing a stop, from the existing cues

## Out of scope

- The line tool, which is issue 06
- Buses stopping at it, which is issue 14

## Done when

- [x] `bulldozer.spec.ts` gains a test that removes a stop by click and three by drag, one that a stop in front of a house is picked first, and one that bulldozes a road with a stop on it and undoes it
- [x] An e2e test places stops on a street, an avenue and a one-way, and is refused on a highway, a ring and a bridge
- [x] Stops on the scale town at each preset stay inside the frame budgets
- [x] Browser evidence: pictures of a stop at each preset, the ghost, the readout and the bulldozer's tag, on an artifact linked from the pull request

## Notes

Nobody builds a second bulldozer. The stop tool has no remove mode.
