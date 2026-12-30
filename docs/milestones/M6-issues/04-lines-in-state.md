# M6-04: Bus lines in state

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 03.

## Goal

A city holds bus lines. Each is an ordered list of stops with a count of buses.

## Scope

- Lines in state as flat arrays by line id: a flag for in use, a name, a colour index, the count of buses, and its stops as a run in one shared array of stop ids. At most 64 lines and 32 stops a line
- `CreateLine` with a list of 2 to 32 stop ids and an optional name. The sim gives the line the first of the 12 fixed colours that the fewest lines use, and the name "Line N" when none is given. A stop may appear twice only as the first and the last, which makes the line a loop. Otherwise the line runs out and back
- `SetLineStops` replaces the list, under the same rules
- `SetLineBuses` sets the count, from 1 to `lines.mostBuses`. Each bus added costs `lines.busPrice` on the construction line, and one taken away gives back nothing
- `RenameLine`, `SetLineColour` and `DeleteLine`
- A stop that goes, by `RemoveStop` or with its road, is taken out of every line that has it. A line left with fewer than two different stops stays in state and is not running. The line re-routes between the stops it has left at the next landing
- A road command that removed stops records each one's places in its lines in its undo record, and the undo puts them back where the line still has room
- A line is running when it has two or more different stops. The flag is derived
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
- [ ] A test that bulldozing a road with a stop on it shortens the stop's lines, and the undo puts the stop back in each at its old place
- [ ] A test that new lines take different colours until all 12 are used
- [ ] A replay fixture that makes, edits and deletes lines
- [ ] A city with 64 lines of 32 stops saves, loads and hashes the same
- [ ] The fixture of the version before loads

## Notes

The first bus is charged by `CreateLine`. A new line starts with one.

Names follow `CreateRoadType`'s rules: trimmed, at most 40 characters, no two the same in any case.

## What the build settled

- A line may hold a stop twice only as its first and last entry, with at least one other stop between, which makes it a loop. `[A, A]` is refused. A line that stops left behind may be `[A]`, `[A, A]` or empty: it stays in state, keeps its buses and does not run until `SetLineStops` gives it two different stops.
- Each line keeps the number of the log entry that made it. A road command's undo record keeps each removed stop's line, index and that number, and the undo puts a stop back only into the same line. A line deleted and made again under the same id, even on the same tick, gets nothing back. A place goes back at its old index, or the end of a shorter list, and is skipped where the line is full or the list would repeat a stop.
- `RemoveStop` keeps no undo record, so the lines it shortens stay short.
- The delta carries each line that changed, whole, and the ids deleted. The host compares the lines line by line only when the table was replaced.
- `lines.mostBuses` is 40, a design figure. The caps and the 12 colours are in `economy.json` with it.
