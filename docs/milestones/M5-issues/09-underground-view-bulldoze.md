# M5-09: Underground view and the new bulldoze targets

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 06.

## Goal

The player can see and pick what is under the ground, and remove raised roads, ramps and tunnels with the one bulldozer. See "Overpasses, underpasses and tunnels" under M5 and "Removing things" under M2 in the PRD.

## Scope

- An underground view, on a button and a free key: buildings, trees and street furniture are hidden, the terrain is drawn faded so the ground's line still reads, and tunnels and the buried part of ramps are drawn in full. Ground roads show as thin outlines for reference. It works in every zoom band. Rail reuses it in M7
- Turning the view on or off changes nothing in the sim and is not in a city file
- The bulldozer registers elevated roads, ramps and road tunnels as targets of the `road` kind, sending `BulldozeRoad`, as the PRD's table says. A tunnel is picked only while the underground view is on, and a raised road only where its deck is under the pointer
- The pick order says where the new targets sit: a raised deck over a building is picked before the building, since the deck is drawn above it. Say why in the PRD's "Pick order"
- The tag gives a raised road's or tunnel's demolition at its level's multiple, less its refund, from `planBulldoze`
- The road and plan tools draw a tunnel being drawn the same way in either view

## Out of scope

- Rail in the underground view, which is M7

## Done when

- [ ] Unit tests for the pick rules: a tunnel not picked above ground and picked in the view, a deck picked over a building
- [ ] A Playwright test builds a tunnel under a block, finds it invisible in the normal view, opens the underground view and finds it drawn and the buildings hidden, bulldozes it there and finds the treasury moved by the tag's price
- [ ] The same test bulldozes an elevated road and a ramp and finds both charged at the tag's price
- [ ] Screenshots of the underground view at street and district zoom in the pull request
- [ ] Frame time with the underground view on, in each band, recorded in the pull request

## Notes

The road meshes are one merged mesh per chunk. Hiding buildings is the existing building layers' visibility. Drawing tunnels needs only the tunnel pieces, which `road-geometry.ts` already builds below the ground.
