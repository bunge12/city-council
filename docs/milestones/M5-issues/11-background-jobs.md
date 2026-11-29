# M5-11: Background jobs on a fixed tick

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: M4.

## Goal

The sim can hand slow work to a background worker and apply its result on a tick chosen when the job started, so the city never depends on how fast the machine is. This is rule 5 in CLAUDE.md, and "Slow systems run off the tick" in the PRD. Nothing does this yet: M3's travel table and the cells settle in slices inside the step.

## Scope

- A job kind in the sim is two pure functions, exported from the sim entry: `input(state)` on the start tick gives a plain object of typed arrays, and `apply(state, output)` on the land tick writes the result into state. Between them a third pure function, `run(input)`, does the work. All three live in `packages/sim` and use only what rule 6 allows
- State records each job in flight: its kind, its start tick and its land tick, chosen on the start tick from balance data alone (`landAfterTicks` per kind), never from the machine
- The step on the land tick applies the output. If the output is not there, the step waits for it. Nothing else in the step reads the job's result early
- The worker host (`packages/client`) starts a job worker beside the sim worker, posts the input with transfer when a job starts, and passes the output to the step. If no worker can start, it runs `run` inline on the land tick
- Node, tests, replays and the soak run `run` inline, so a replay gives the same state as the browser
- A save between the start and land ticks holds the job's input, as `travelLast` holds M3's copy, so a city loaded mid-job runs the job again and lands the same result on the same tick (M5.md, "Where the assignment runs")
- Shared memory is not used. The input is copied with transfer, and the pull request records its size and the copy time for the trips and assignment input issue 13 will send, on the 500,000 city (M5.md, "Shared memory")
- The debug panel shows each job in flight with its start and land ticks, how long the worker took, and any wait on the land tick
- A test job kind, a sum over a large array, proves the plumbing before issue 13 uses it
- `SNAPSHOT_VERSION` and the protocol version go up for jobs in flight and their saved input, with a migration and a test

## Out of scope

- The assignment itself, which is issue 13
- Moving M3's travel table or land value to a job. They stay in the step unless issue 14 or 15 finds a reason

## Done when

- [ ] A test runs the test job in a worker and inline over the same input and finds the outputs equal byte for byte
- [ ] A scenario test runs a session three ways, with a fast worker, with a worker delayed until every output is late, and inline, and finds the same state hash at every tick
- [ ] A test saves a city between a job's start and land ticks, loads it, and finds the same hash on the land tick as the run that never saved
- [ ] A Playwright test finds the job worker running in the page and the step waiting, not skipping, when the worker is held back
- [ ] The migration test loads a version 40 city and finds no jobs in flight
- [ ] A replay gives the same state hash

## Notes

A worker can start another worker in Chromium, Firefox and Safari, so the job worker may belong to the sim worker rather than the page. Choose whichever keeps the transport simplest and say why.

The server in M10 runs the same three functions, in a worker thread of its own or inline. Keep the host code that runs a job apart from the browser transport so the spike can reuse it.
