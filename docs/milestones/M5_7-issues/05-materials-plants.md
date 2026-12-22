# M5.7-05: Materials plants

Milestone: M5.7 Goods and trade. Spec: [M5_7.md](../M5_7.md). Depends on: M5.6.

## Goal

Industrial zones grow two kinds of building: materials plants, which make raw materials, and factories, which turn them into goods. See "The chain" under "M5.7" in the PRD.

## Scope

- Each industrial type in `buildings.json` gets what it makes: raw materials or goods. A commercial or mixed type takes goods. Offices and homes are outside the chain
- New plant types, appended to the file, one at least for each density, with lot sizes and jobs a cell in the range the factories of that density have. The eleven industrial types a saved city may hold all stay factories
- The plants' buildings in the North American theme pack, in the M5.5 look: three or more variants each from the shared kit, with stacks and vents named as smoke spots, simplified far models, and construction sites
- The grower builds plants and factories on industrial lots by a fixed share from `buildings.json`, a half as a placeholder, until issue 06 gives it the city's imports to choose by
- `generateScaleCity` splits its industrial room between plants and factories by the same share
- The readout of an industrial building says which it is
- No snapshot bump: a building stores its type by its place in the file, and the new types are appended. A test opens a version 52 save and finds every building the type it was

## Out of scope

- The balance, the flows and the grower's real choice, which are issue 06
- Trailers, containers and steam, which are issue 16
- Shift times, which are issue 09
- A way for the player to pick which grows

## Done when

- [ ] A test holds every industrial type to a kind, and every density to at least one plant and one factory that fit the lots its zone offers
- [ ] A grower test: an industrial zone left to grow holds both kinds near the share
- [ ] The look lab gains an industrial scene with plants in it, or the existing one is redrawn, at every preset
- [ ] The far models and the full models agree in colour and outline, by the checks M5.5 added
- [ ] Draw calls and triangles on the 500,000 city against the budgets in `frame-budgets.json`, in the pull request
- [ ] Replay fixtures that grow industry are recorded again, and the pull request says which
- [ ] Browser evidence of each plant type at each preset, published as an artifact and linked on the pull request

## Notes

The spec lists the other way to do this: name the tank farm and the processing plant as plants. If the project owner picks that before this issue starts, the new types and their models drop out, and a saved city's tank farms change what they make.

If this grows past one session, land the kind in the data, the grower's share and the scale generator first, with the plants drawn by a factory's model, and the theme pack's buildings in a second pull request under the same issue.

The scale cities are recorded again in issue 06, not here, so the benches move once.
