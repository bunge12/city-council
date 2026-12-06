# M5.5-13: Roofs and parts near the camera

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 11.

## Goal

Flat roofs look like roofs, with gravel, membrane or tar and the plant on them, and at High a building close to the camera gains the parts that make it read as built: cornices, balconies and entrances. See "The buildings" under "M5.5 Look" in the PRD.

## Scope

- Flat roofs in tan gravel, white membrane and dark tar, chosen by a hash and the building type, in `palettes.json`
- Roof kits: vents, mechanical units in muted metal greys and off-whites, parapets and skylights, placed on each flat roof by a hash of the building, kept clear of its edges and its tower
- Cornices, balconies and entrances, added to buildings near the camera at High: generated parts that follow the facade's floors and spacing, in a range from the camera in the render config, faded in and out so nothing pops
- Roof materials at Balanced, roof kits at Balanced in the street band, facade parts at High
- Moved out of `lookSlice`: the slice's roof kit now serves every flat roof

## Out of scope

- Pitched roofs on houses, which are issue 12
- Parts in the district and city bands, where they are smaller than a pixel

## Done when

- [ ] `VISUAL_FEATURES` has the roofs and roof kits at Balanced and facade parts at High
- [ ] Unit tests that kits stay on the roof and clear of its edges, and that the same building gets the same parts twice
- [ ] The look lab's pictures before and after at each preset on both backends, and a camera moving toward a tower shows the parts fading in, not popping
- [ ] Draw calls, triangles and tab memory in the street band on the 500,000 city at Balanced and High, against `main`'s

## Notes

The parts near the camera follow the same rule as the building levels of detail (M2-13): what is added near the camera is built a few chunks a frame, and the frame keeps drawing.
