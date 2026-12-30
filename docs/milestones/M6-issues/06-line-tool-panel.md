# M6-06: The line tool and the line panel

Milestone: M6 Public transport: buses. Spec: [M6.md](../M6.md). Depends on: 04, 05.

## Goal

The player draws a line by clicking stops in order, and manages every line in one panel.

## Scope

- A line tool beside the stop tool. Each click on a stop adds it to the draft, and the draft is drawn as a ribbon along the quickest road route between its stops, found on the client's copy of the roads. A click on the first stop closes a loop. Enter or a double click sends `CreateLine`, and Escape drops the draft. The tool asks for no colour and no name: the sim assigns both, and the draft is drawn in the colour the line will get
- A click with the line tool where there is no stop places one first, with the stop tool's price and refusals, and adds it
- The line panel, a window like the trade panel, with a button in the top bar. It lists the city's lines, each with its colour, name, stops, length, buses and whether it is running. Until issue 08 lands the wait reads as a dash
- In the panel a line's buses go up and down with two buttons that send `SetLineBuses`, with the price of the next bus on the button. Rename in place, a picker of the 12 fixed colours to change the one it was given, and Delete with a confirm
- Selecting a line in the panel draws it on the map in its colour and lists its stops in order. Stops can be dragged in the list to reorder, removed from the line, and "Add stops" picks the line tool up with this line as the draft, which sends `SetLineStops`
- A line that is not running says why: it has one stop left
- "lines" is a window id, so Escape closes it

## Out of scope

- Riders, crowding and money in the panel, which are issues 10, 12 and 17
- The transit overlay, which is issue 17
- Bus lines as bulldozer targets. The panel deletes them

## Done when

- [ ] An e2e test draws a line of four stops, a loop, and a line through a stop it places on the way
- [ ] An e2e test draws three lines and finds three different colours, none picked by the player
- [ ] An e2e test adds and removes a bus, renames, recolours, reorders and deletes
- [ ] The panel with 64 lines scrolls and stays inside the layout at 1280 by 720
- [ ] Browser evidence: the tool's draft, the panel and a selected line, on an artifact linked from the pull request

## Notes

The ribbon the tool draws is the client's guess. The sim's path lands with issue 08 and is drawn from state from then on.

Follow `ui-layout` in the project's notes for where the button and the window sit.
