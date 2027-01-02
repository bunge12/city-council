<img src="packages/client/public/logo.svg" alt="" width="96" height="96">

# City Council

A city builder that runs in a desktop browser. Free-form roads, zoning along them, demand, traffic, transit and services, with one city that several people can build together from a shared link.

One person builds it with Claude, in the open.

Play the current build at <https://bunge12.github.io/city-council/>. It is redeployed on every merge to `main`.

## Where it stands

It is early. You can lay out a road network on a generated map, zone the land along it and watch a town grow. People move in, take jobs and leave when there are none. Every road costs money, buildings pay tax, and the city keeps one budget that closes once a game month. Commuters, shoppers and freight load the roads, and a congested road slows the city down.

M0, the foundation, is done:

- A 12 km map generated from a seed, with land, water, trees and grass
- Orbit, pan and zoom, on WebGPU with a WebGL 2 fallback
- The simulation running in a Web Worker at 10 ticks a second, with pause, 1x, 2x and 4x
- Saves in the browser, plus download and import of a city as a `.city` file
- An activity log of every command, and replay tests that rebuild a city from its seed and that log

M1, road networks, is done:

- Streets, avenues and one-way roads, straight or curved, that split and join into intersections where they meet
- Snapping to nodes, segments and angles, with guide lines, a parallel offset and a length snap
- A grid tool that lays out a block grid in one drag and one click
- Bridges where a road crosses water, and roads at different levels that cross without an intersection
- Upgrade, bulldoze and undo
- A pathfinder that routes between any two connected points, and outside connections at the map edge
- Blocks enclosed by roads, found and outlined in the debug panel
- A scale check on a generated network of 30,000 segments

M2, zoning and buildings, is done:

- Five zones at three densities, painted on 8 m cells along the roads
- Buildings that grow on zoned lots, from houses and corner stores to towers, malls and factories, with their own models and colours
- Rezoning that leaves standing buildings in place, and a bulldozer for roads and buildings
- Lighting, shadows and three graphics presets: Low, Balanced and High
- Three levels of detail for buildings, by how far out the camera is
- A scale check on that network grown out to 57,000 buildings

M3, demand, is done:

- People move in from the outside connections, take the jobs their education allows, nearer ones first, and leave after a month without work
- Four demand bars, for residential, commercial, office and industrial, decide what grows and how fast, and their tooltips say why
- An all-residential town stalls until it has work. Each cell builds at the density it is zoned for, so an R3 lot gets a tower straight away
- Births, deaths, children leaving home and households moving on, a little every game day
- Homes and workplaces that people leave stand vacant, then abandoned, and come back when demand does
- Built ground zoned up is redeveloped over game months, and people in a bulldozed home move to others with room
- A first land value from road access, water, the city centre and industry, with an overlay, which decides which lots fill first
- The population and its trend in the top bar, and a statistics panel that graphs a hundred years of history
- Sounds for the tools, wind and construction, with volume settings
- Scale checks on generated cities of 50,000, 200,000 and 500,000 residents

M4, the economy, is done:

- One treasury in whole dollars, in the bottom right, that starts on a grant and may fall to a small overdraft, past which anything that costs money is refused with the price and what is left
- Roads cost 2026 prices to build and a yearly share of that to keep, charged a day at a time
- Property tax on homes, sales tax on shops and output tax on offices and factories, with a rate for each that also moves its demand bar
- Developers pay a development charge on each new building, and a higher charge slows building in that zone
- A budget panel with last month and this month line by line, graphs, tax and charge sliders, and loans the city repays monthly within a credit limit that grows with it
- Clearing an occupied building pays its value, its people's relocation and a premium, shown on the bulldozer before the click, and the people moved are less satisfied for a year
- Population milestones that pay grants and unlock densities 2 and 3, larger loans and City Hall, which goes up on a lot of its own, grows with the city and opens the budget when clicked
- A budget overlay showing which blocks pay their way and which lose money on their roads
- Money sounds, and money in the activity log beside each command
- Scale checks of the same three cities with a treasury, tax rates, a loan and City Hall in them

M5, traffic, is done:

- A Plan switch that turns the road, grid, upgrade and bulldoze tools into drafting tools: named plans that show their full cost, reserve their ground and build all or a picked part in one click
- Highways, which open at the Small city milestone, built raised, lowered or at grade, with ramps, overpasses and tunnels, so an interchange can be built by hand (one-click interchanges and roundabouts are M5.6)
- An elevated road clears the buildings under it and is noisy beside it. A tunnel costs more and leaves the ground above as it was
- Commutes, shopping trips and freight loaded onto the roads as flows in four periods of the day, routed in a background worker once a game day and landed on a fixed tick
- A traffic overlay that colours each road from free to far over capacity, and a click on a road that shows where its traffic comes from and goes to
- Long commutes lower residential demand, congestion and road noise lower land value, and the average commute is graphed in the statistics panel
- Cars at street level that drive routes the sim assigned, each standing for real people, with a panel for any car and a camera that follows it
- Traffic and industry sounds at street level and a city hum further out
- Scale checks of the routing on the three test cities, the largest with 500,000 residents

M5.5, the look, is done. The city looks real in daylight, with no change to the sim:

- Three graphics presets: Low stays bare and fast, Balanced has most of the look, High all of it. Choosing one switches it without a reload, and the city keeps drawing while its shaders compile
- A sky that lights the city, haze, filmic tone mapping, ambient occlusion and sun shadows in cascades that do not crawl, with physically based materials
- Worn asphalt and faded paint, kerbs and lighter sidewalks, meadow, scrub, rock and sand on the terrain, and water tinted by its depth, with waves at High on WebGPU
- House lots with lawns, drives, paths, fences and hedges, car parks with painted bays, factory yards and plazas, street trees, hydrants and parked cars
- Curtain walls and masonry facades, shopfronts with awnings and signs, house and industrial materials, roofs in gravel, membrane and tar with their kits, cornices and balconies near the camera, and rooms behind the glass at High
- Far buildings in the same colours, construction sites and City Hall in the new look
- Clouds and their shadows, smoke from factory stacks, and trees that sway at High
- One style for the interface: a type scale, Lucide icons and one panel style
- A look lab that draws fixed scenes at every preset on both backends, so each change to the look shows before and after

M5.6, interchange and roundabout tools, is done:

- Every road 12 m, 18 m or 24 m wide and made of 3 m slots, and a road builder where the player fills the slots to make road types of their own
- Widening a road buys the buildings beside it, shown with their price before the click, and an upgrade within a road's width takes none
- A large avenue, a 3-lane one-way and a one-way highway, and a tool that draws two parallel roads in one stroke
- One click drafts a diamond, trumpet, directional T or cloverleaf where a highway meets another road, as a plan with its cost, and a highway drawn to end on another at the same level becomes a trumpet
- One click replaces a ground junction with a roundabout, a real ring of road with an island and yield lines that clogs when overloaded
- Everything built is ordinary road: the road, upgrade and bulldoze tools and undo work on every piece

M5.7, goods and trade, is done:

- Materials plants make raw materials, factories turn them into goods, and shops sell them. The grower picks plant or factory by what the city is short of
- Once a game day the city supplies itself first, then exports its surplus and imports what it lacks through the outside connections
- Imports cut a factory's output and a shop's sales, so a city with no industry runs on imports and earns less. A city with a road cut off from outside trades only inside itself and closes no building
- Trucks drive every flow and enter and leave at the outside connections, each loading a road as two cars, and yards fill with trailers, containers and steam
- A trade panel, readouts that say where a building's goods come from, and graphs of the share imported
- Traffic that settles from one day to the next, junctions that cost more as they load, queues that spill back onto the roads behind them, a left turn that costs more than going straight, and a road signs tool that gives a junction traffic lights, yield signs or a main road the others yield to
- The overlay shows a few days' average, a list of the worst bottlenecks, and roads over capacity drawn as queues

## Roadmap

Fifteen milestones, built in order. There are no dates. The full table, with the exit test for each, is in [the PRD](docs/PRD.md#module-roadmap).

| # | Milestone | Status |
| --- | --- | --- |
| M0 | Foundation and terrain | Done |
| M1 | Road networks | Done |
| M2 | Zoning and buildings | Done |
| M3 | Demand | Done |
| M4 | Economy | Done |
| M5 | Traffic | Done |
| M5.5 | Look | Done |
| M5.6 | Interchange and roundabout tools | Done |
| M5.7 | Goods and trade | Done |
| M6 | Public transport: buses | Next |
| M7 | Rail transport | |
| M8 | Services | |
| M9 | Utilities, districts and policies | |
| M10 | Multiplayer | |
| M11 | Polish and launch | |

v1 is done when two people can open a link, build a working city of 500,000 residents together, and come back the next day to find it as they left it.

## Run it

You need Node 22 and pnpm 10. The exact Node version is in `.nvmrc`.

```
pnpm install
pnpm dev
```

Then open the address Vite prints. Add `?webgl` to the address to force the WebGL 2 path, and `?preset=low`, `?preset=balanced` or `?preset=high` to force a graphics preset. The backquote key opens the debug panel.

```
pnpm test    unit, scenario and replay tests
pnpm lint
pnpm e2e     Playwright walkthroughs
pnpm soak    one hour of game time at 4x, reporting tick time and memory
pnpm bench   times the hot sim queries on a 30,000 segment network
pnpm balance runs the standard cities for ten game years, a line a year
pnpm build
```

## How it is built

The code is three packages.

```
packages/sim      game state and rules, headless, no DOM
packages/client   three.js renderer, React UI, input, the Web Worker host
packages/server   empty until the multiplayer spike
```

The whole plan rests on one rule. `sim` takes commands and produces state, and it never touches rendering, the clock or `Math.random`. In single player it runs in a worker. In multiplayer the same package will run on a server, and the client will not know the difference. The rules that keep this true are short, and they are in [CLAUDE.md](CLAUDE.md). Lint enforces the ones it can.

## Credits

The look follows [Slop New York](https://github.com/mrdoob/slop-newyork) by Mr.doob, MIT licensed, and some of its code is ported here: the sky and the haze (`packages/client/src/render/sky.ts`), the post-processing and its screen space reflections (`pipeline.ts`), the water and its wave texture (`water.ts`), the trees with canopies (`trees.ts`), the asphalt, sidewalks and road paint (`road-materials.ts`), the facades and the rooms behind the glass (`facades.ts`), the value noise its shaders share (`noise.ts`), the sky's light (`sky-light.ts`), car paint (`car-meshes.ts`) and the shopfronts in the North American theme's generators. Each ported file keeps its MIT notice and says what changed, and the license in full is `packages/client/src/render/slop-newyork-license.txt`. The sky's model is three.js's SkyMesh (the Preetham model), which Slop New York draws, ported to our own shader without its clouds.

The interface's icons are from [Lucide](https://lucide.dev), ISC licensed, through `lucide-react`. The icons Lucide has no match for, the road tool, the bulldozer, the road types, the drawing modes and the underground view, are drawn in its stroke in `packages/client/src/ui/icons.tsx`.

## Read more

- The plan and every design decision: [docs/PRD.md](docs/PRD.md)
- The next milestone, buses: [M6](docs/milestones/M6.md)
- The milestones so far: [M5.7](docs/milestones/M5_7.md), [M5.6](docs/milestones/M5_6.md), [M5.5](docs/milestones/M5_5.md), [M5](docs/milestones/M5.md), [M4](docs/milestones/M4.md), [M3](docs/milestones/M3.md), [M2](docs/milestones/M2.md), [M1](docs/milestones/M1.md) and [M0](docs/milestones/M0.md)
- How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md)

MIT licensed.
