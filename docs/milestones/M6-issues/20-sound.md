# M6-20: Sound for buses and street life

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 14, 15.

## Goal

Two ambient layers arrive with their sources: a bus passing, and street life where people walk. See "Sound" in the PRD.

## Scope

- Buses: a diesel engine lower and slower than the cars', a hiss of brakes and doors at a stop, made in code as the cars are. Heard when a drawn bus is in view in the street band, placed left or right by where it is on screen
- Street life: a soft murmur and footsteps, louder with the people drawn in view. Synthesised if it can be made to sound like people, and if not, left as footsteps alone until the open question on recordings is answered
- Both fade into the city hum in the district band and are silent in the city band
- Both count against the cap on voices and follow the ambience volume and the mute
- An interface cue for a line made and a line deleted

## Out of scope

- Announcements, bells and voices
- Music

## Done when

- [ ] `sound.spec.ts` and `ambience.spec.ts` check each layer starts with its source in view and stops without it
- [ ] The loops are made over several frames, none longer than 2 ms of work a frame
- [ ] A listening page on an artifact, with each layer alone and in the mix, linked from the pull request for the project owner to approve

## Notes

Read the project's notes on sound first. Traffic made of filtered noise was turned down once as static, and a murmur made of noise will be heard the same way.
