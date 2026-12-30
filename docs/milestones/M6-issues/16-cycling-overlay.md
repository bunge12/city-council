# M6-16: The cycling overlay and cyclists

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 02, 11.

## Goal

The player sees where people cycle and where the lane network has gaps, and cyclists ride at street zoom. See "Cycling" in the PRD.

## Scope

- A cycling overlay, an entry in `OVERLAYS` with a key. Each direction of a road is coloured by its cyclists a day on one sequential scale with a legend
- A gap is a stretch with many cyclists and no bike lane. The overlay marks it with a dashed edge, from a least count in the client's config
- Hovering a road gives its cyclists a day each way and its bike lane
- Cyclists drawn in the street band: a generated figure on a bike, instanced, riding in the bike lane where there is one and at the road's edge otherwise, at the cycling speed
- A cyclist stands for a real pop. A click opens the card with its home, where it is going and the ride's time
- Low draws none. A share and a cap at Balanced and High in the client's config

## Out of scope

- A list of gaps, like the bottleneck list
- Bike parking and bikes at buildings

## Done when

- [ ] Unit tests: the gap rule, and that cyclists drawn on a segment follow its figure
- [ ] `overlay-colours.spec.ts` covers the new overlay on both backends
- [ ] An e2e test turns the overlay on, upgrades a street to bike lanes on a held clock, steps to the next landing and reads more cyclists on it
- [ ] Frame budgets hold in the street band with cyclists
- [ ] Browser evidence: the overlay before and after a lane, and cyclists at street zoom, on an artifact linked from the pull request

## Notes

If issue 11 fell back to times by zone and loaded no segment, this overlay colours zones by their bike trips, the gap marks go, and cyclists are drawn from the zone trips on paths the client finds. Say so in the PRD.
