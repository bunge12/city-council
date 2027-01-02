// The look lab's scenes and their fixed cameras (M5.5-01, #654). Each camera
// is worked out from the city it looks at, so it still finds its subject if
// a change to the sim moves a building: the lab city (look-lab-city.ts) for
// every scene but the last, and the 50,000 resident scale city, loaded from
// its file (scale-city-files.ts), from the city band.
//
// A scene's name and a camera's name make the picture's file name,
// `<scene>-<camera>-<preset>-<backend>.png`, so neither may change without
// a reason: a look pull request's before and after pair up by them.

import { buildingInfo, generateTerrain, heightAt, type SimState } from "../packages/sim/src/index";
import { isSegment } from "../packages/sim/src/roads/network";
import { CONSTRUCTION } from "../packages/client/src/render/config";
import { BRIDGE, DOWNTOWN, FACTORY_STREET, FLYOVER, FLYOVER_STREET, GATE, HOUSE_STREET, INTERCHANGE, MIXED_STREET, ROUNDABOUT, SEED, SIDE_LANES, STATIONS } from "./look-lab-city";

export type Vec3 = readonly [number, number, number];

export interface LabCamera {
  name: string;
  /** What it is there to show, for the contact sheet. */
  about: string;
  position: Vec3;
  target: Vec3;
}

export interface LabScene {
  name: string;
  /** What the scene holds, for the contact sheet. */
  about: string;
  cameras: LabCamera[];
}

const TERRAIN = generateTerrain(SEED);
/** The ground at (x, z), or the water where it is under it. */
const top = (x: number, z: number): number => Math.max(heightAt(TERRAIN, x, z), TERRAIN.waterLevel);

/** A camera `up` metres over the ground at (x, z), looking at the ground at (tx, tz) and `lift` metres over it. */
function camera(name: string, about: string, x: number, z: number, up: number, tx: number, tz: number, lift = 0): LabCamera {
  return { name, about, position: [x, top(x, z) + up, z], target: [tx, top(tx, tz) + lift, tz] };
}

/** The middle of building `id`'s lot. */
function lotMiddle(state: SimState, id: number): { x: number; z: number } {
  const c = buildingInfo(state, id)?.corners;
  if (!c || c.length < 8) throw new Error(`no lot for building ${id}`);
  return { x: ((c[0] ?? 0) + (c[2] ?? 0) + (c[4] ?? 0) + (c[6] ?? 0)) / 4, z: ((c[1] ?? 0) + (c[3] ?? 0) + (c[5] ?? 0) + (c[7] ?? 0)) / 4 };
}

/** The building furthest into its construction on the site street, which the lab city saved part way up. */
function siteBuilding(state: SimState): number {
  const b = state.buildings;
  let best = -1;
  for (let id = 0; id < b.flags.length; id++) {
    if (b.flags[id] === 0) continue;
    const age = state.tick - (b.builtAt[id] ?? 0);
    if (age >= CONSTRUCTION.ticks) continue;
    if (best < 0 || (b.builtAt[id] ?? 0) < (b.builtAt[best] ?? 0)) best = id;
  }
  if (best < 0) throw new Error("no building is under construction in the lab city");
  return best;
}

/**
 * The lab city's scenes by name, in the order labCityScenes gives them. Each is a look lab test of its own at each
 * preset and backend (#711), named before the lab city is built.
 */
export const LAB_CITY_SCENE_NAMES = ["downtown", "hall", "houses", "mixed", "factories", "site", "highway", "shore", "parts", "parts-near", "pullback", "district", "roundabout", "interchange", "side-lanes", "station"] as const;

/** The lab city's scenes, each with its cameras. */
export function labCityScenes(state: SimState): LabScene[] {
  const midZ = (DOWNTOWN.z0 + DOWNTOWN.z1) / 2;
  const site = lotMiddle(state, siteBuilding(state));
  const f = FLYOVER;
  const across = (MIXED_STREET.z0 + MIXED_STREET.z1) / 2;
  const comingIn = (back: number) =>
    camera(`in-${back}`, `${back} m west of the mixed street, 45 m up, looking east at its flats`, MIXED_STREET.x - back, across, 45, MIXED_STREET.x + 12, across, 12);
  return [
    {
      name: "downtown",
      about: "Towers, offices and shops on blocks at density 3, City Hall at the south edge",
      cameras: [
        camera("street", "Street level, north up the avenue's street through downtown", GATE.x + 3, DOWNTOWN.z1 - 8, 12, GATE.x, DOWNTOWN.z0 + 40, 25),
        camera("corner", "From the south-east, over City Hall to the towers", DOWNTOWN.x1 + 80, DOWNTOWN.z1 + 220, 170, GATE.x, midZ),
        // M5.5-13: the flat roofs, their finishes and their kits.
        camera("roofs", "Down over the roofs of the blocks east of the avenue, from 70 m over the street", GATE.x + 20, DOWNTOWN.z1 - 40, 70, GATE.x + 90, DOWNTOWN.z1 - 140),
      ],
    },
    {
      name: "hall",
      about: "City Hall at the south edge of downtown, in stone and copper (M5.5-14)",
      cameras: [
        camera("forecourt", "City Hall from the north-east, 32 m up over the road, at its forecourt and portico", GATE.x + 100, DOWNTOWN.z1 + 5, 32, GATE.x + 10, DOWNTOWN.z1 + 50, 14),
      ],
    },
    {
      name: "houses",
      about: "A street of houses at density 1, with yards",
      cameras: [camera("street", "Street level, west along the houses' street", HOUSE_STREET.x1 - 50, HOUSE_STREET.z + 14, 10, HOUSE_STREET.x0 + 40, HOUSE_STREET.z, 2)],
    },
    {
      name: "mixed",
      about: "A mid-rise mixed street at density 2: homes over shops",
      cameras: [
        camera("street", "Street level, north along the mixed street", MIXED_STREET.x + 6, MIXED_STREET.z1 - 6, 12, MIXED_STREET.x, MIXED_STREET.z0 + 30, 8),
        // As low as the player's camera goes (CAMERA_LIMITS: 60 m from a target on the ground, 8 degrees down), from the park east of the street, west at its shopfronts (M5.5-11).
        camera("shops", "As low as the camera goes, from across the mixed street at its west shopfronts", MIXED_STREET.x + 48, MIXED_STREET.z1 - 52, 8.6, MIXED_STREET.x - 11, MIXED_STREET.z1 - 70),
        // M5.5-13: cornices, balconies and entrances at Balanced and High (#760).
        camera("close", "From the park across the mixed street, 14 m up, at the flats over its shops", MIXED_STREET.x + 50, MIXED_STREET.z1 - 110, 14, MIXED_STREET.x - 14, MIXED_STREET.z1 - 150, 12),
      ],
    },
    {
      name: "factories",
      about: "A factory yard: sheds, factories and plants at densities 2 and 3",
      cameras: [camera("yard", "From the south, over the factories' street", FACTORY_STREET.x0 + 160, FACTORY_STREET.z + 130, 60, FACTORY_STREET.x0 + 160, FACTORY_STREET.z)],
    },
    {
      name: "site",
      about: "A building under construction, a third of the way up, on a street zoned last",
      cameras: [camera("close", "The site from the south-east, across the street", site.x + 70, site.z + 90, 45, site.x, site.z, 6)],
    },
    {
      name: "highway",
      about: "A highway off the north one: up a ramp onto an elevated stretch, down again and into a tunnel, with ramps to the avenue under it",
      cameras: [
        camera("elevated", "The elevated stretch over the avenue, and its ramps", FLYOVER_STREET.x - 140, f.z + 150, 40, FLYOVER_STREET.x, f.z, 8),
        camera("tunnel", "The tunnel's mouth", f.tunnelFrom - 150, f.z + 90, 30, f.tunnelFrom + 60, f.z),
      ],
    },
    {
      name: "shore",
      about: "A street across seed 2026's inlet on a bridge, the banks sloping down to the water",
      cameras: [camera("bridge", "From the west bank, across the bridge", BRIDGE.x0 - 80, BRIDGE.z + 160, 35, (BRIDGE.x0 + BRIDGE.x1) / 2, BRIDGE.z)],
    },
    // Two scenes of two cameras, not one of four: a camera takes up to five minutes on WebGPU in software, and four
    // ran past the test's limit on every runner (#761).
    {
      name: "parts",
      about: "The camera coming in toward the mixed street's flats from the west over the houses, where the roof kits fade in (M5.5-13)",
      cameras: [320, 250].map(comingIn),
    },
    {
      name: "parts-near",
      about: "The camera coming in toward the mixed street's flats from the west over the houses, where the cornices and balconies fade in (M5.5-13)",
      cameras: [210, 170].map(comingIn),
    },
    {
      name: "pullback",
      // Two cameras, as the parts' scenes have (#761).
      about: "Downtown's roofs from the south-east as the camera pulls back past the full form's reach, so a roof's colour can be held up across the switch to the simple form",
      cameras: [600, 900].map((back) =>
        camera(`back-${back}`, `${back} m south-east of downtown's middle, as high as it is far, looking at it`, GATE.x + back * 0.6, midZ + back * 0.8, back, GATE.x, midZ),
      ),
    },
    {
      name: "district",
      about: "Downtown and the streets round it from the district band, with traffic, and from higher up as boxes and as the city band's blocks (M5.5-14)",
      cameras: [
        camera("traffic", "650 m up from the south, below the height cars are drawn to", GATE.x, DOWNTOWN.z1 + 650, 650, GATE.x, midZ),
        camera("boxes", "1,500 m up from the south-east, where downtown's buildings are boxes", GATE.x + 630, midZ + 840, 1500, GATE.x, midZ),
        camera("blocks", "3,100 m up from the south-east, in the city band, where they are blocks", GATE.x + 1300, midZ + 1740, 3100, GATE.x, midZ),
      ],
    },
    {
      name: "roundabout",
      about: "A ring from the roundabout generator where four streets met: its island in grass behind a kerb, with trees, and yield teeth and signs on each street that joins (M5.6-17)",
      cameras: [
        camera("street", "From the south-east, 25 m up, across one street at the ring and its island", ROUNDABOUT.x + 70, ROUNDABOUT.z + 55, 25, ROUNDABOUT.x, ROUNDABOUT.z),
        camera("district", "400 m up from the south, the ring and its four streets", ROUNDABOUT.x, ROUNDABOUT.z + 300, 400, ROUNDABOUT.x, ROUNDABOUT.z),
      ],
    },
    {
      name: "interchange",
      about: "A trumpet from the interchange generator where a highway ends on another: chevrons painted in each ramp's gore, the ground inside its loop and between its ramps, and the ramps' decks over the highway (M5.6-17)",
      cameras: [
        camera("street", "From the south-west, 20 m up and 50 m off, the painted gore where a ramp leaves the highway", INTERCHANGE.x - 370, INTERCHANGE.z + 45, 20, INTERCHANGE.x - 330, INTERCHANGE.z + 15),
        camera("district", "550 m up from the south, the trumpet's loop, its ramps and the two highways", INTERCHANGE.x - 50, INTERCHANGE.z + 600, 550, INTERCHANGE.x - 50, INTERCHANGE.z + 50),
      ],
    },
    {
      name: "side-lanes",
      about: "A street with bike lanes, an avenue with bus lanes and an avenue with bike lanes, side by side, and a street across them (M6-02)",
      cameras: [
        camera("street", "From the south-west, 38 m up, along the three roads", SIDE_LANES.cross - 100, SIDE_LANES.roads[2].z + 32, 38, SIDE_LANES.cross - 45, SIDE_LANES.roads[1].z + 6),
        camera("junction", "Down over the bus lanes' junction from 75 m, where every lane stops at its edge", SIDE_LANES.cross - 18, SIDE_LANES.roads[1].z + 30, 75, SIDE_LANES.cross - 14, SIDE_LANES.roads[1].z + 4),
      ],
    },
    {
      name: "station",
      about: "A bus station of each size on one street, with buses of the lines that start there in the bays (M6-24)",
      cameras: [
        camera("small", "From across the street, 30 m up, into the small station's yard", STATIONS.small + 24, STATIONS.z + 30, 30, STATIONS.small, STATIONS.z - 20),
        camera("large", "From across the street, 45 m up, over the large station's two banks of bays", STATIONS.large + 20, STATIONS.z - 42, 45, STATIONS.large, STATIONS.z + 26),
      ],
    },
  ];
}

/** The 50,000 resident scale city from the city band: the middle of its roads, from high enough to take them all in. */
export function scaleCityScene(state: SimState): LabScene {
  const net = state.roads;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let seg = 0; seg < net.segFlags.length; seg++) {
    if (!isSegment(net, seg)) continue;
    for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) {
      const x = net.nodeX[node] ?? 0;
      const z = net.nodeZ[node] ?? 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    }
  }
  const x = (x0 + x1) / 2;
  const z = (z0 + z1) / 2;
  const span = Math.max(x1 - x0, z1 - z0);
  return {
    name: "scale",
    about: "The 50,000 resident scale city, loaded from its file",
    cameras: [camera("city", "The city band, from the south over the middle of its roads", x, z + span * 0.55, span * 0.75, x, z)],
  };
}
