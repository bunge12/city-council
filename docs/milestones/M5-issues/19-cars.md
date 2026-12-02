# M5-19: Cars on screen

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 25.

## Goal

At street level cars drive the routes the assignment gave, more on busy roads and slower on congested ones, and each car stands for a real pop the player can click and follow. See "What the player sees" under M5 in the PRD.

## Scope

- In the street band the client draws cars on the roads in view, in proportion to each segment's volume in the chosen period. Cars vanish at district height, as the zoom band table says
- Which cars: for the segments in view the client asks `segmentTrips` (issue 25) once when the view settles and again when an assignment lands, picks zone pairs weighted by their cars, and asks `tripPops` for the pops on them. Each car routes with `assignedRoute` on the mirror. A commuter drives from home to workplace in the morning peak and back in the evening. A pop of 80 people shows as a few cars, not 80 (M5.md, "What the client knows of a car's route")
- Time on screen: cars move on a clock of their own, not the game's. At 1x a game day is 10 s, so a car at game speed would cross the map in a tick. A car drives at its segment's congested speed in real time times `carTimeScale` in the client's render config, whatever the game speed, and slower where its road is congested. Pausing the game stops the cars where they are (changed after the first version, see the PRD), and a new assignment changes only the cars spawned after it
- Clicking a car opens a panel: the pop it stands for, how many people, its home and its workplace or shop, and where the car is going. "Follow" keeps the camera on it until it arrives or the player moves the camera
- Car counts per preset in `render/config.ts`, fewer at Low, as the PRD's preset table says. The presets have no numeric settings today, so add a per-preset table beside `VISUAL_FEATURES`
- Nothing here touches the sim. Cars are drawn from routes the sim already assigned (rule 8)

## Out of scope

- Transit riders and cyclists, which arrive with M6
- Car models beyond a few simple shapes and colours

## Done when

- [ ] Unit tests for picking pairs by cars and for a car's position along a route at a given speed and time scale
- [ ] A Playwright test zooms to street level over a busy avenue and finds more cars on it than on a quiet street, clicks a car and finds the panel's home and workplace those `tripPops` gave, follows a car on a short trip and finds it end at that workplace within a time limit
- [ ] Frame time at street level over the 500,000 city at Low and Balanced, with the car counts used, in the pull request
- [ ] Screenshots of cars at street level and of the car panel in the pull request

## Notes

Instance the cars, one mesh per model, as buildings are. A route is worked out only when a car is spawned, never per frame.
