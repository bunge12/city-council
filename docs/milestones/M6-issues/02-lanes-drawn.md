# M6-02: Bus lanes and bike lanes drawn

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 01.

## Goal

The player sees a bus lane and a bike lane on the road, in the tray and in the road builder.

## Scope

- Road surfaces from slots draw a bus lane in red with a "BUS" marking and a solid line beside it, and a bike lane in green with a bike mark. A protected lane has a raised kerb strip between it and the cars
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

The project owner chose red for bus lanes and green for bike lanes on 30 December 2026. Pick shades dull enough to sit beside the asphalt, and put them in `render/config.ts`.

Issue 01 left the client listing none of the three types. Add their ids to `TOOL_ROAD_TYPES` in `tools/road-tool.ts`, which the tray and the builder's list of built-in types both read, and to the lists by type id in `render/config.ts`: `crossings.types`, without which a street loses its zebra crossings when it gains bike lanes, and the surface colours and paint wear if the defaults do not suit.
