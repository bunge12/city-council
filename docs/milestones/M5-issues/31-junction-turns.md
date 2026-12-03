# M5-31: Cars take turns at junctions

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: 27. GitHub: #571.

## Goal

Cars on screen stop driving into a junction from every road at once. At lights they wait for their green, and at yield signs the car that came first goes first.

## Scope

- A car's path records where it enters and leaves each junction of three or more roads, its stop line and its exit
- At signals, the type the sim's `junctionTypeOf` gives, the client runs a light cycle per junction on the cars' own clock, which stands still while the game is paused. A road and the road straight across from it share a phase. Each phase has `CARS.signalGreen`, `CARS.signalAmber` and `CARS.signalAllRed` seconds. On red or amber a car stops at the stop line, unless it is too close to stop
- At yield signs a car joins its turn `CARS.junctionApproach` metres before its stop line. The car that joined first goes first, and no car enters while one from another road is in the junction or let through ahead of it
- A car queued behind one held at a junction does not count towards `CARS.mostWait`. The car at the stop line goes anyway after `CARS.junctionMostWait`, after a full cycle at signals

## Out of scope

- Anything in the sim. Waiting only changes how cars are drawn and feeds nothing back
- Signal heads that change colour with the phase, and turn lanes or protected turns

## Done when

- [ ] Unit tests for crossings, light phases, turn-taking at yield signs and the queue at a red light
- [ ] The cars walkthrough shows a car held at the lights
- [ ] Browser evidence on the pull request
