# M6-09: The bus in the split

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 08.

## Goal

People take the bus when it beats their other modes, and the roads beside a good line carry fewer cars. See "M6 Public transport: buses" in the PRD.

## Scope

- A graph of stops and lines, built in the job from issue 08's figures. Boarding a line at a stop costs half its wait at the waiting weight. Riding costs the hop's morning time at the riding weight. Changing lines at a stop two lines share costs the next line's wait. Changing between two stops within `modes.bus.transferMetres` costs the walk between them and then the wait. Neither needs a station. A trip may change lines up to `modes.bus.mostChanges` times, 2
- One search for each origin zone that has a stop within `modes.bus.accessMetres` of its centre. It starts at every such stop with the walk to it, and reaches a destination zone through the stop that gives the least cost with the walk from it
- The bus's cost for a pair is that least cost plus the fare turned into seconds by the wealth band's value of time. One fare a trip, however many transfers. The fare is a constant here until issue 12 puts it in state
- The split offers the bus to every pair the search reaches, beside driving and walking
- Each pair's bus riders go on every hop of the lines they ride, by period, and on the stops where they board and leave
- The landing writes, for each line and period, the riders on each hop, and for each stop and period the people boarding and leaving. State also keeps each line's riders a day
- Bus trips are kept by pair, sparse, in people, with the stops used, for the client's questions and issues 15 and 18
- Each stop's figures count the people changing lines there apart from those boarding and leaving
- The city's and each zone's trips by mode, and the statistics series, count the bus
- `generateScaleCity` draws a bus network along the avenues of each scale city, a line for each few kilometres of avenue with stops about 400 m apart, and the three cities are recorded again once, here
- `SNAPSHOT_VERSION` and the protocol version go up, with a migration and a test
- The circle the client draws round a stop reads `modes.bus.accessMetres`, and `STOP_AREAS.metres` in the client's `render/config.ts` goes

## Out of scope

- Capacity, which is issue 10. Here a line takes every rider
- Cycling to a stop, which is M7
- Bus stations, which are issue 23
- Money, which is issue 12

## Done when

- [ ] The PRD's scenario test: a line beside a jammed road takes riders, and the road's morning volume falls
- [ ] The same line beside an empty road takes far fewer riders
- [ ] A test that more buses on a line raise its riders
- [ ] A town where homes are on one line and jobs on another: riders reach the jobs by changing at the stop both lines share. The same with the two lines' stops 100 m apart: riders walk between them. No station in either
- [ ] A test that a trip needing one change is taken less than a direct one of the same ride, and that no trip changes more than `mostChanges` times
- [ ] A test that a town left alone for thirty game days holds each line's riders within a tenth from one day to the next after the first ten
- [ ] Riders on the hops add up to the bus trips in the table, exactly
- [ ] The same hash with the worker fast, late and inline
- [ ] On the 500,000 city with its network: the share of trips by bus, the job's longest path against `assignment.job`, the snapshot's size, and a landing part's time against its 10 ms, in the pull request
- [ ] Replay fixtures recorded again, and the pull request says which. Every bench that reads the scale cities checked against its budget

## Notes

If the job is past its budget here, stop and report before tuning. M6.md, "Risks to settle early", has the order of what gives way.

If this grows past one session, land the search, the split and the riders first, and the scale cities' network with their recording in a second pull request under the same issue.

#1049 comes first if it is open. A landing writes more from here on.
