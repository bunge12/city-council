# M6-02: Bus lanes and bike lanes drawn

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 01.

## Goal

The player sees a bus lane and a bike lane on the road, in the tray and in the road builder.

## Scope

- Road surfaces from slots draw a bus lane in its own colour with a "BUS" marking and a solid line beside it, and a bike lane in its own colour with a bike mark. A protected lane has a raised kerb strip between it and the cars
- At a junction the lanes stop at the junction's edge, as car lanes do
- The road builder lists both kinds, with halves for the bike lane, and disables each with the sim's reason where a rule forbids it
- The tray's cards draw the new slots as stripes in the builder's colours, and the three new types sit under their width class
- Low draws the lane colours and no markings. Balanced and High draw both
- The district and city bands draw nothing new
- A look lab scene with the three new types side by side

## Out of scope

- Buses and cyclists, which are issues 14 and 16
- Kerbside parked cars beside a bike lane

## Done when

- [ ] Geometry tests for a road with each kind of lane, both directions
- [ ] An e2e test builds each new type and takes a picture at each preset, on both backends
- [ ] `road-builder.spec.ts` builds a custom type with a bus lane and one with a bike lane
- [ ] Draw calls and triangles in the street band on the scale town stay inside the frame budgets
- [ ] Browser evidence: before and after pictures of the three types, the tray and the builder, on an artifact linked from the pull request

## Notes

The colours are the art direction's call. Start from a dark red for buses and a green for bikes, both dull enough to sit beside the asphalt, and put them in `render/config.ts`.
