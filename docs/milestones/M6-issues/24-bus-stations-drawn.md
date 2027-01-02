# M6-24: Bus stations placed and drawn

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 05, 14, 23.

## Goal

The player places a bus station with a tool, sees it and its buses, and removes it with the bulldozer.

## Scope

- Two entries beside the stop tool, the station for 6 lines and the one for 12. A ghost of the building follows the pointer and snaps to a road's frontage, with the price in the readout. A click sends `PlaceBusStation`, and a refusal shows the sim's reason
- A station model in the theme pack for each size, generated in code: a canopy over bays, a small building and a forecourt, with a sign
- The line tool treats a station as a stop. A click on it adds it to the draft, and a station that is full says so in the readout
- Buses of the lines that call are drawn standing in the bays for their dwell. A line that ends there turns inside
- Stations are a target kind in `BULLDOZE_TARGETS`, picked as a building is. The tag says the lines that call there and the price, and a click sends `BulldozeBusStation`
- The road bulldozer's tag counts a station its road takes with it
- A station's hover readout says its size, the lines that call and how many more it can take. With the transit overlay on it shows people boarding, leaving and changing lines
- Low draws the building and no people. Balanced and High draw walkers going in and out, from issue 15's share
- A look lab scene of a station with buses in it

## Out of scope

- Shops and services inside a station
- An interior the camera can enter

## Done when

- [x] An e2e test places both sizes, ends two lines at one and is refused a seventh line at the small one
- [x] `bulldozer.spec.ts` removes a station by click, and removes one with its road, which then cannot be undone
- [x] Draw calls and triangles in the street band on the scale town with a station in view, at each preset, inside the frame budgets
- [x] Browser evidence: pictures of both sizes at each preset, the ghost, the readouts and the bulldozer's tag, on an artifact linked from the pull request

## Notes

The lot sizes come from issue 23. If a model does not fit its lot with twelve bays, change the lot there, not the model's scale here.

The large lot became 7 by 5 cells: twelve bays with lanes in and out did not fit 6 by 6.

The issue asked for an undo that brings a station back with its road. A station is a building, and buildings never come back, so #1079 settled that the change cannot be undone. The road's tag says so.
