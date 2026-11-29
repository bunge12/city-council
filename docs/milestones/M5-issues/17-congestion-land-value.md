# M5-17: Congestion and road noise in land value

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 07, 13.

## Goal

Land beside a congested or noisy road is worth less, and the level a road is built at decides how much. See "Land value" and the table under "Overpasses, underpasses and tunnels" in the PRD.

## Scope

- Two new land value inputs, in `landvalue.json`:
  - congestion: points off a cell for the volume over capacity of the segment it fronts at the morning peak, past a threshold
  - road noise: points off the cells within a radius of a segment, falling to nothing at its edge, by its volume and its road type, with a highway worse than an avenue
- By level: an elevated road's noise reaches further than a ground road's, a tunnel makes none along its length, and each tunnel mouth, where a ramp from issue 07 meets the ground, makes noise like a ground road of its type for a short length
- Both are worked out from the volumes in state when the assignment lands and kept in a grid like M3's pollution, in whole points, so the sum is the same in any order and a grid kept through a city's history equals one built at load
- Land value stays derived, as M3-13 made it. The grid is derived from the volumes in state
- The land value overlay and the hover readout show the new inputs with the others

## Out of scope

- Noise from rail, which is M7

## Done when

- [ ] Unit tests find a cell beside an overloaded avenue worth less than the same cell on a quiet one, and cells beside an elevated road lose more than beside the same road on the ground
- [ ] A test finds cells over a tunnel unchanged and cells at its mouths lowered
- [ ] A test builds the grid through a session and again at load and finds them equal
- [ ] The time to update the grid when an assignment lands on the 500,000 city in the pull request
- [ ] No change to the shape of state. A replay gives the same state hash, with fixtures recorded again where the order lots fill in moved

## Notes

Land value orders which lots fill and sets newcomers' wealth (M3-25), so this moves growth. Run `pnpm balance` before and after.
