# M5-11: Background jobs on a fixed tick

Milestone: M5 Traffic. Spec: [M5.md](../M5.md). Depends on: M4.

## Goal

The sim can hand slow work to a background worker and apply its result on a tick chosen when the job started, so the city never depends on how fast the machine is. This is rule 5 in CLAUDE.md, and "Slow systems run off the tick" in the PRD. Nothing does this yet: M3's travel table and the cells settle in slices inside the step.

## Scope

- A job kind in the sim is three pure functions, exported from the sim entry and using only what rule 6 allows. `input(state)` runs in the step on the start tick and copies what the job reads out of state into a plain object of typed arrays, and nothing more: no trip table or search runs in the step. `run(input)` does the work and gives an output of typed arrays. `apply(state, output)` runs in the step on the land tick and writes the result into state
- State records each job in flight: its kind, its start tick and its land tick, chosen on the start tick from balance data alone (`landAfterTicks` per kind), never from the machine
- The step on the land tick applies the output. If the output is not there, the step waits for it. Nothing in the step reads the job's result before the land tick
- The worker host (`packages/client`) starts a job worker beside the sim worker and posts the input to it with transfer when a job starts. The input is a copy made for the job, so moving it costs the sim nothing. If no worker can start, the host runs `run` inline on the land tick
- Node tests and replays run `run` inline, so a replay gives the same state as the browser. The soak hosts the city as the page does and runs jobs in a `worker_threads` worker, so it measures the step without the job's work in it and sees any wait
- A save between the start and land ticks finishes the job first, from the worker or inline, and stores its output, not its input (M5.md, "Where the assignment runs"). A city loaded from that save applies the stored output on the land tick. The output is a pure function of the input, so this lands the same result as a run that never saved. The save records how long it waited for the job
- Shared memory is not used (M5.md, "Shared memory")
- The debug panel shows each job in flight with its start and land ticks, how long the worker took, and any wait on the land tick
- A test job kind, a sum over a large array, proves the plumbing before issue 13 uses it
- `SNAPSHOT_VERSION` and the protocol version go up for jobs in flight and a saved output, with a migration and a test

## Out of scope

- The assignment itself, which is issue 13. The size of its input and the time to copy it on the 500,000 city are measured there
- Moving M3's travel table or land value to a job. They stay in the step

## Done when

- [ ] A test runs the test job in a worker and inline over the same input and finds the outputs equal byte for byte
- [ ] A scenario test runs a session three ways, with a fast worker, with a worker delayed until every output is late, and inline, and finds the same state hash at every tick
- [ ] A test saves a city between a job's start and land ticks, loads it, and finds the same hash on the land tick as the run that never saved
- [ ] A Playwright test finds the job worker running in the page and the step waiting, not skipping, when the worker is held back
- [ ] The soak runs the test job in a worker thread and passes
- [ ] The migration test loads a city of the version before and finds no jobs in flight
- [ ] A replay gives the same state hash

## Notes

A worker can start another worker in Chromium, Firefox and Safari, so the job worker may belong to the sim worker rather than the page. Choose whichever keeps the transport simplest and say why.

The server in M10 runs the same three functions, in a worker thread of its own or inline. Keep the host code that runs a job apart from the browser transport so the spike can reuse it.
