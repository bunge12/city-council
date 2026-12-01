// A small diamond interchange built from ramps and an overpass by hand
// (issue #471), as the PRD says interchanges are built: no prefabricated
// pieces. The roads are plain `BuildRoad` payloads, so a sim test, a
// replay fixture, a bench, a balance city or a walkthrough can send them
// as they are. Needs the highway open, money for it, and ground no steeper
// than the highway's slope limit for about 700 m each side of the centre.
//
// A north-south street runs through the centre on the ground. The highway
// runs east-west over it at elevated level 1: it climbs from the ground 700 m
// west, passes over the street, and comes down to the ground 700 m east.
// Four highway ramps join it to the street, two each side. Each leaves the
// highway at a junction 300 m from the street, at elevated level 1, and
// lands on the street at a T-junction of its own: a junction that holds two
// highway segments may hold no other road (M5-06), so the two ramps on one
// side of the highway cannot share a junction with the street.
//
//                    street
//                      |
//        R2 ________   |   ________ R4          z - 150 and z - 250
//   H1 ___/________\___|___/________\___ H3     z, elevated over the street
//        \_ R1 ____/   |   \____ R3 _/          z + 150 and z + 250
//                      |

import type { BuildRoadPayload } from "../src/index";

/** One road of the interchange, in the order it is built. */
export interface InterchangeRoad {
  /** What it is, for a test's message. */
  name: string;
  payload: BuildRoadPayload;
}

/** How far each part of the interchange stands from its centre, metres. */
export const DIAMOND = Object.freeze({
  /** The street runs this far north and south of the centre. */
  street: 400,
  /** The highway starts and ends on the ground this far west and east. */
  highway: 700,
  /** The junctions where the ramps leave the highway, west and east. */
  ramps: 300,
  /** Where the west ramps land on the street, north and south. */
  westLanding: 150,
  /** Where the east ramps land on the street, north and south. */
  eastLanding: 250,
});

const at = (x: number, z: number) => ({ x, z });

/** The roads of a diamond interchange centred on (x, z), in the order to build them. */
export function diamondInterchange(x: number, z: number): InterchangeRoad[] {
  const { street, highway, ramps, westLanding, eastLanding } = DIAMOND;
  const road = (name: string, from: [number, number], to: [number, number], type: string, level?: string, toLevel?: string): InterchangeRoad => {
    const payload: BuildRoadPayload = { from: at(from[0], from[1]), to: at(to[0], to[1]), type };
    if (level !== undefined) payload.level = level;
    if (toLevel !== undefined) payload.toLevel = toLevel;
    return { name, payload };
  };
  return [
    road("the street", [x, z - street], [x, z + street], "street"),
    road("the highway's climb from the west", [x - highway, z], [x - ramps, z], "highway", "ground", "elevated1"),
    road("the overpass", [x - ramps, z], [x + ramps, z], "highway", "elevated1"),
    road("the highway's descent to the east", [x + ramps, z], [x + highway, z], "highway", "elevated1", "ground"),
    road("the north-west ramp, down to the street", [x - ramps, z], [x, z + westLanding], "highway", "elevated1", "ground"),
    road("the south-west ramp, up from the street", [x, z - westLanding], [x - ramps, z], "highway", "ground", "elevated1"),
    road("the north-east ramp, up from the street", [x, z + eastLanding], [x + ramps, z], "highway", "ground", "elevated1"),
    road("the south-east ramp, down to the street", [x + ramps, z], [x, z - eastLanding], "highway", "elevated1", "ground"),
  ];
}
