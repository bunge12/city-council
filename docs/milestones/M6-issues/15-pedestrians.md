# M6-15: Pedestrians

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 09.

## Goal

People walk on the sidewalks at street zoom, each standing for a real pop on a trip the sim assigned. See "Pedestrians" in the PRD.

## Scope

- Who walks: pops on a walking trip, and bus riders between a building and their stop
- The client asks the sim for the walking trips and the bus trips of the traffic zones in view, as it asks for a segment's car trips, and draws a share of them set by the preset
- A walker's path is found by the client on its copy of the roads: along the sidewalks of roads that are not highways, crossing at junctions. A road with no sidewalk slot is walked along its edge
- The figures are simple generated shapes in varied colours, drawn as instances, with a two-pose walk
- More people show where more trips start and end, so a shop street and a stop are busier than a quiet row of houses
- A click opens the car's card with the walker's home, where they are going and how long the trip takes
- Low draws none. Balanced and High draw a share from the client's config, with a cap
- Drawn only in the street band

## Out of scope

- Queues, crowding and any effect on cars
- Following a rider onto the bus, which is issue 18
- Park cells and paths, which are M7 and M8
- Sound, which is issue 20

## Done when

- [ ] Unit tests: a walker's path stays on sidewalks and crosses only at junctions, and the people drawn for a zone are a share of its trips
- [ ] An e2e test on a held clock counts walkers on a shop street against a house street, and clicks one
- [ ] The sim's question for a view's zones on the 500,000 city, timed, in the pull request. It must not hold a step past the tick
- [ ] Frame time, draw calls and triangles in the street band on the scale town at Balanced and High, inside the frame budgets
- [ ] Browser evidence: a short recording at street zoom and pictures at each preset, on an artifact linked from the pull request

## Notes

`segmentTrips` holds up the sim worker for up to half a second on the largest city. The question here is by zone and reads the tables the job already split, so it should be far cheaper. If it is not, ask for fewer zones a time.

A pop of 80 people shows as a few figures, never 80.
