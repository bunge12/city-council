# M6-18: Follow a rider door to door

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 14, 15.

## Goal

The camera follows one person from their door to a stop, onto a bus, along the line and off again to where they are going. See "Pedestrians" in the PRD.

## Scope

- A bus rider's drawn trip has three legs: the walk to the boarding stop, the ride, and the walk from the last stop. A trip with a transfer has a ride for each line and a walk between
- At the stop the figure waits until one of the line's drawn buses arrives, boards it and is hidden while aboard. At the last stop it leaves the bus and walks on
- The card's Follow keeps the camera on the figure, then on the bus, then on the figure again. The card says which leg the rider is on and the line's name
- A walker waiting at a stop stands still, facing the road
- When the line's buses are capped out of view by the preset, the followed rider's bus is still drawn

## Out of scope

- Riders seen through the bus's windows
- A crowd at a stop sized to its real boardings

## Done when

- [ ] Unit tests for the legs of a direct trip and a trip with one transfer, and that the rider leaves at the right stop
- [ ] An e2e test on a held clock follows a rider through all three legs and reads the card on each
- [ ] The M5 and M5.7 car follow tests still pass
- [ ] Browser evidence: a recording of one rider door to door, on an artifact linked from the pull request

## Notes

The wait a rider is drawn standing for is the wait for a drawn bus, not the line's figure. They are close when every bus is drawn and can differ under a cap.
