# M5-28: The car card says who is in the car

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 19. GitHub: #567.

## What's wrong now

The car card prints the pop's size as if it were the car's passengers. A car from a tower reads "Household 145,682, 76 people". A tower's pop is a block of up to 100 residents who share a workplace, and the sim sends that block as many cars.

## Scope

- A pop in a density 1 home is one household. Its card reads "Household of 3".
- A pop in a denser home is a block of residents. Its card reads "Commuter, one of 76 residents of this block", or "Shopper" on a shopping trip.
- The pop's number leaves the visible text. It stays in `data-pop` for the tests.

## Out of scope

- Anything in the sim. The trips already count a block's cars correctly.

## Done when

- [ ] Unit tests for both wordings
- [ ] The cars walkthrough passes
- [ ] Browser evidence of the card for a house and for a tower
