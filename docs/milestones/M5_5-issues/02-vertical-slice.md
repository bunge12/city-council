# M5.5-02: The vertical slice

Milestone: M5.5 Look. Spec: [M5_5.md](../M5_5.md). Depends on: 01.

## Goal

One downtown block and one street of houses are taken to the full High look before the work fans out, so the project owner can judge the direction on our own buildings and roads before the rest is spent on it. Low density housing is most of a city and has no code to port, so the house street is the riskiest half. See "The work, in five layers" and "Risks" under "M5.5 Look" in the PRD.

## Scope

- On the look lab's downtown scene, at High on WebGPU: a sky that lights the scene, filmic tone mapping, ambient occlusion, sun shadows, physically based materials for walls, glass, roofs and roads, a curtain wall facade with floor bands, shopfronts on the ground floor, asphalt with wear and faded paint, kerbs and a sidewalk, and a roof kit on one flat roof. Ported from Slop New York where it has the piece
- On the lab's house street, under the same sky and light: each house's lot with a lawn, a driveway to the road and a path to the door, a fence or hedge round the yard, siding or brick walls, a shingled roof, a garage door and a porch, a street tree and a parked car. Written here: Slop New York has no suburbs
- All of it behind one feature, `lookSlice`, which only `?look=slice` turns on. No player sees it
- Each ported file keeps its MIT notice and says what changed
- Both scenes at Balanced and Low with `?look=slice`, to show what each preset would keep

## Out of scope

- Every other building type, road type and scene. Issues 03 to 15 take each piece to the whole city and every preset
- Performance work. Record the cost and move on

## Done when

- [ ] Both scenes' pictures at all three presets with and without `?look=slice`, on an artifact linked on the pull request
- [ ] Draw calls, passes, triangles and the time from first frame to the preset's switch on both scenes, with and without the slice
- [ ] Without `?look=slice` every picture in the lab is unchanged
- [ ] The project owner has approved the slice on the artifact, or said what changes before issue 03 starts

## Notes

The slice is a throwaway probe, judged on its pictures and not on its code. Hard-code what it needs, skip the config and the presets' plumbing, and port only as much as the two scenes show. Issues 03 to 13 may take from it or rewrite it, and each removes its part from `lookSlice`. The close-out checks that `lookSlice` is gone.

If the house street cannot be made to look right with generated parts, say so plainly in the pull request with the pictures, and what would fix it: more parts, a different light, or an authored model for the house. That choice goes to the project owner before the layers start.

If the pinned three.js lacks a node a ported piece needs, write it here or leave the piece out and say so. Do not move the pin in this pull request.

If this grows past one session, land the downtown block first and the house street in a second pull request under the same issue. The owner approves both together.
