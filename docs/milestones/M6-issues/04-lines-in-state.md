# M6-04: Bus lines in state

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 03.

## Goal

A city holds bus lines. Each is an ordered list of stops with a count of buses.

## Scope

- Lines in state as flat arrays by line id: a flag for in use, a name, a colour index, the count of buses, and its stops as a run in one shared array of stop ids. At most 64 lines and 32 stops a line
- `CreateLine` with a list of 2 to 32 stop ids, a name and a colour. A stop may appear twice only as the first and the last, which makes the line a loop. Otherwise the line runs out and back
- `SetLineStops` replaces the list, under the same rules
- `SetLineBuses` sets the count, from 1 to `lines.mostBuses`. Each bus added costs `lines.busPrice` on the construction line, and one taken away gives back nothing
- `RenameLine`, `SetLineColour` and `DeleteLine`
- `RemoveStop` takes the stop out of every line that has it. A line left with fewer than two different stops stays in state and is not running
- A line is running when it has two or more stops that each serve a road. The flag is derived
- `lines.busPrice` in `economy.json` is $500,000 in 2024 dollars, from the PRD's price table. `lines.mostBuses` and the caps are design figures
- Deltas carry a line that changed, whole. The protocol version goes up
- `SNAPSHOT_VERSION` goes up, with a migration and a test

## Out of scope

- A line's path, wait and riders, which are issues 08 and 09
- The tool and the panel, which are issue 06
- Selling a bus back
- Depots, which are M7

## Done when

- [ ] Unit tests for every command and each refusal: an unknown stop, one stop, a repeat in the middle, a 33rd stop, a 65th line, a name too long, no money for a bus
- [ ] A test that removing a stop shortens its lines and stops a line left with one
- [ ] A replay fixture that makes, edits and deletes lines
- [ ] A city with 64 lines of 32 stops saves, loads and hashes the same
- [ ] The fixture of the version before loads

## Notes

The first bus is charged by `CreateLine`. A new line starts with one.

Names follow `CreateRoadType`'s rules: trimmed, at most 40 characters, no two the same in any case.
