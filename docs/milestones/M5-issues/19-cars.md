# M5-19: Cars on screen

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 13.

## Goal

At street level cars drive the routes the assignment gave, more on busy roads and slower on congested ones, and each car stands for a real pop the player can click and follow. See "What the player sees" under M5 in the PRD.

## Scope

- In the street band the client draws cars on the roads in view, in proportion to each segment's volume in the chosen period. Cars vanish at district height, as the zoom band table says
- Each car stands for a pop whose trip crosses the view. The client picks pops from the mirror, weighted by their trip's cars, and gives each a route: the sim's `findRoute` on the mirror's graph with the congested times the delta carries (M5.md, "What the client knows of a car's route"). A commuter drives from its home to its workplace in the morning peak and back in the evening
- A car moves along its route at the segment's congested speed, so it slows where the road is congested, and a pop of 80 people shows as a few cars, not 80
- Clicking a car opens a panel: the pop it stands for, how many people, its home and its workplace, and where the car is going. "Follow" keeps the camera on it until it arrives or the player moves the camera
- Car counts per preset in `render/config.ts`, fewer at Low, as the PRD's preset table says. The presets have no numeric settings today, so add a per-preset table beside `VISUAL_FEATURES`
- Nothing here touches the sim. Cars are drawn from routes the sim already assigned (rule 8)

## Out of scope

- Transit riders and cyclists, which arrive with M6
- Car models beyond a few simple shapes and colours

## Done when

- [ ] Unit tests for picking pops by volume and for a car's position along a route at a given speed
- [ ] A Playwright test zooms to street level over a busy avenue and finds more cars on it than on a quiet street, clicks a car and finds the panel's home and workplace those of a pop in the mirror, follows it and finds it end at that workplace
- [ ] A test finds a car's route equal to the route the sim's search gives for that pair with the same times
- [ ] Frame time at street level over the 500,000 city at Low and Balanced, with the car counts used, in the pull request
- [ ] Screenshots of cars at street level and of the car panel in the pull request

## Notes

Instance the cars, one mesh per model, as buildings are. A route is recomputed only when a car is spawned, never per frame.
