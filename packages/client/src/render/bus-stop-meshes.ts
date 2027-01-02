// The bus stops on screen (M6-05): a sign for each side served and a
// shelter, where bus-stops.ts puts them, in the street and district bands.
//
// Every sign is one instance of one mesh and every shelter one of another:
// two draw calls for the whole city, which holds at most `stops.max` stops.
// All of them are written, wherever the camera is, and written again only
// when a stop, the road under it or a drive in front of it changes, so
// moving the camera does no work here and never redraws a shadow map.

import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, DoubleSide, InstancedMesh, Mesh, MeshBasicNodeMaterial, Object3D, type Material, type Scene } from "three/webgpu";
import { NONE, isStationStop, isStop, type StopState, type Terrain } from "@city-council/sim";
import type { Ray } from "../camera/pick";
import type { ZoomBand } from "../camera/zoom-band";
import type { Extent } from "./building-lod";
import { rayBoxDistance } from "./building-pick";
import { placeStopPieces, type StopPiece, type StopPlace } from "./bus-stops";
import { BUS_STOPS } from "./config";
import { chunkAt, neighbourhood, type RoadNet } from "./road-geometry";
import { createPropMaterial, merged, paint } from "./road-meshes";
import { SHADOW_THICKNESS } from "./shadow-cascades";
import { hazeLess } from "./sky";
import { stillGroup } from "./still";
import { buildZoneMarks } from "./zone-preview";

const S = BUS_STOPS.shelter;
const G = BUS_STOPS.sign;
const C = BUS_STOPS.colours;
/** Metres a post goes into the ground, so it meets it on a slope. */
const SUNK = 0.4;

/** A box from (x0, y0, z0) to (x1, y1, z1). */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): BoxGeometry {
  return new BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
}

/**
 * The sign: a pole under a blue box with a white bus on each of its four
 * sides, and a timetable below it. A flat plate would be a line to a camera
 * looking across the road, so it is a box. The origin is its foot, +z
 * toward the road.
 */
export function stopSignGeometry(): BufferGeometry {
  const top = G.high;
  const low = top - G.size;
  const half = G.size / 2;
  // A part of the bus, `a0` to `a1` across the face and `y0` to `y1` up it, as shares of its size. It stands `out` past
  // two faces at once, along x and then along z, each part a little further than the last.
  const onFaces = (a0: number, y0: number, a1: number, y1: number, out: number, hex: number) => {
    const [from, to, y, Y] = [a0 * G.size, a1 * G.size, low + y0 * G.size, low + y1 * G.size];
    const reach = half + out;
    return [paint(box(-reach, y, from, reach, Y, to), hex, "sign"), paint(box(from, y, -reach, to, Y, reach), hex, "sign")];
  };
  return merged([
    paint(new CylinderGeometry(0.06, 0.06, low + SUNK, 6, 1).translate(0, (low - SUNK) / 2, 0), C.pole, "pole"),
    paint(box(-half, low, -half, half, top, half), C.sign, "sign"),
    ...onFaces(-0.36, 0.28, 0.36, 0.8, 0.015, C.white),
    ...onFaces(-0.28, 0.48, 0.28, 0.7, 0.03, C.sign),
    ...onFaces(-0.28, 0.16, -0.12, 0.29, 0.02, C.white),
    ...onFaces(0.12, 0.16, 0.28, 0.29, 0.02, C.white),
    paint(box(-0.04, 1.1, -0.24, 0.04, 1.75, 0.24), C.panel, "sign"),
  ]);
}

/**
 * The shelter: a roof on four posts, glass behind and at the end the buses
 * come from, a lit panel there and a bench. The origin is the middle of its
 * floor, +z toward the road and -x the way the buses go.
 */
export function shelterGeometry(): BufferGeometry {
  const x = S.long / 2;
  const z = S.deep / 2;
  const under = S.high - 0.16;
  const post = (px: number, pz: number) => paint(box(px - 0.05, -SUNK, pz - 0.05, px + 0.05, under, pz + 0.05), C.frame, "housing");
  return merged([
    post(-x + 0.1, -z + 0.08),
    post(x - 0.1, -z + 0.08),
    post(-x + 0.1, z - 0.2),
    post(x - 0.1, z - 0.2),
    // The roof overhangs toward the road, in the sign's blue with a pale rim under it.
    paint(box(-x, S.high - 0.07, -z, x, S.high, z), C.roof, "enamel"),
    paint(box(-x, under, -z, x, S.high - 0.07, z), C.panel, "enamel"),
    paint(box(-x + 0.15, 0.3, -z + 0.06, x - 0.15, under - 0.1, -z + 0.1), C.glass, "lens"),
    paint(box(x - 0.16, 0.3, -z + 0.12, x - 0.06, under - 0.1, z - 0.24), C.panel, "sign"),
    paint(box(-x + 0.7, 0.42, -z + 0.16, x - 0.7, 0.5, -z + 0.56), C.bench, "sign"),
    paint(box(-x + 0.9, -0.05, -z + 0.3, -x + 0.98, 0.42, -z + 0.42), C.frame, "housing"),
    paint(box(x - 0.98, -0.05, -z + 0.3, x - 0.9, 0.42, -z + 0.42), C.frame, "housing"),
  ]);
}

/** What the pointer has to hit, in each piece's own frame. */
const BOXES: Record<StopPiece["kind"], Extent> = {
  shelter: { minX: -S.long / 2, maxX: S.long / 2, minY: 0, maxY: S.high, minZ: -S.deep / 2, maxZ: S.deep / 2 },
  sign: { minX: -G.size / 2, maxX: G.size / 2, minY: 0, maxY: G.high, minZ: -G.size / 2, maxZ: G.size / 2 },
};

/** Writes `pieces` into `mesh` as its instances from `from` on. */
function write(mesh: InstancedMesh, pieces: readonly StopPiece[]): void {
  const at = new Object3D();
  pieces.forEach((p, k) => {
    at.position.set(p.x, p.y, p.z);
    at.rotation.set(0, p.angle, 0);
    at.updateMatrix();
    mesh.setMatrixAt(k, at.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
}

/** An instanced mesh of one kind of piece that grows as it is given more, hidden with one instance while it has none, so a switch's precompile finds it (lighting.ts, `standInScene`). */
interface PieceMesh {
  set(pieces: readonly StopPiece[]): void;
  show(on: boolean): void;
  count(): number;
  shown(): boolean;
  dispose(): void;
}

function pieceMesh(root: Object3D, geometry: BufferGeometry, material: Material, name: string, ready: (mesh: InstancedMesh) => void): PieceMesh {
  const make = (capacity: number) => {
    const m = new InstancedMesh(geometry, material, capacity);
    m.name = name;
    // Its instances stand all over the map.
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.count = 1;
    m.visible = false;
    ready(m);
    root.add(m);
    return m;
  };
  let mesh = make(1);
  let n = 0;
  let on = false;
  const show = () => {
    mesh.count = Math.max(1, n);
    mesh.visible = on && n > 0;
  };
  return {
    set(pieces) {
      if (pieces.length > mesh.instanceMatrix.count) {
        root.remove(mesh);
        mesh.dispose();
        mesh = make(Math.max(pieces.length, mesh.instanceMatrix.count * 2, 16));
      }
      write(mesh, pieces);
      n = pieces.length;
      show();
    },
    show(next) {
      on = next;
      show();
    },
    count: () => n,
    shown: () => mesh.visible,
    dispose() {
      root.remove(mesh);
      mesh.dispose();
    },
  };
}

export interface BusStopLayer {
  /** Takes the city's stops and roads as they are now. Nothing moves until `flush`. */
  show(net: RoadNet, stops: StopState): void;
  /** The roads or the lots of `chunks` changed: the stops in them are placed again by `flush`. */
  stale(chunks: Iterable<number>): void;
  /** Places the stops that changed. Returns the chunks where one came, went or moved, whose street props make room for it. */
  flush(): number[];
  /** The lines of ground the stops in `chunk` keep clear of street props, `MOUTH_STRIDE` floats each (street-props.ts), or null. */
  clear(chunk: number): Float32Array | null;
  /** Stop `id` as drawn, or null: not a stop, its road is gone, or a bus station's, which its building draws (M6-24). */
  place(id: number): StopPlace | null;
  /** Where a stop at `along` on segment `seg` would be drawn, for the tool's ghost. */
  placeAt(net: RoadNet, seg: number, along: number): StopPlace | null;
  /** The stop whose sign or shelter `ray` meets first, no further than `limit`, or -1. None while they are hidden. */
  pick(ray: Ray, limit?: number): { stop: number; distance: number } | null;
  /** Whether the shelters are drawn: not at Low. */
  setShelters(on: boolean): void;
  shelters(): boolean;
  setBand(band: ZoomBand): void;
  /** Shows or hides them all: the underground view hides them. */
  setVisible(on: boolean): void;
  /** Signs and shelters drawn now. */
  counts(): { signs: number; shelters: number };
  dispose(): void;
}

/** Whether two placements put the same pieces at the same points. */
function samePlace(a: StopPlace | null, b: StopPlace | null): boolean {
  if (!a || !b) return a === b;
  return a.pieces.length === b.pieces.length && a.pieces.every((p, k) => { const q = b.pieces[k]; return q !== undefined && p.kind === q.kind && p.x === q.x && p.y === q.y && p.z === q.z && p.angle === q.angle; });
}

/** `mouths` gives the drives' mouths of the lots filed under a chunk (building-meshes.ts, `parking`). */
export function createBusStopLayer(terrain: Terrain, parent: Object3D, mouths: (chunk: number) => Float32Array | null): BusStopLayer {
  const root = stillGroup();
  root.name = "bus stops";
  parent.add(root);
  const material = createPropMaterial();
  material.name = "bus stops";
  const signModel = stopSignGeometry();
  const shelterModel = shelterGeometry();
  const signs = pieceMesh(root, signModel, material, "bus stop signs", (m) => {
    // As the street lights: too thin to cast one worth its pass.
    m.castShadow = false;
    m.receiveShadow = true;
  });
  const shelters = pieceMesh(root, shelterModel, material, "bus shelters", (m) => {
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData[SHADOW_THICKNESS] = BUS_STOPS.thickness;
  });

  let band: ZoomBand = "city";
  let visible = true;
  let sheltersOn = false;
  let net: RoadNet | null = null;
  let stops: StopState | null = null;
  /** Each stop drawn by id: its row as it was when it was placed, and where. */
  const placed = new Map<number, { seg: number; along: number; chunk: number; station: boolean; place: StopPlace | null }>();
  /** The stops in each chunk, and their lines of clear ground. */
  let byChunk = new Map<number, Float32Array>();
  /** Chunks whose stops are to be placed again, or null for all of them. */
  let dirty: Set<number> | null = new Set();
  let changed = false;

  const on = () => visible && band !== "city";
  const showThem = () => {
    signs.show(on());
    shelters.show(on() && sheltersOn);
  };

  /** The drives near chunk `chunk`: one filed under the next chunk can still meet a road in this one. */
  const nearMouths = (chunk: number, known = new Map<number, Float32Array | null>()): (Float32Array | null)[] =>
    neighbourhood(chunk).map((c) => {
      let m = known.get(c);
      if (m === undefined) {
        m = mouths(c);
        known.set(c, m);
      }
      return m;
    });

  return {
    show(nextNet, next) {
      if (nextNet !== net) {
        net = nextNet;
        dirty = null;
        changed = true;
      }
      if (next !== stops) {
        stops = next;
        changed = true;
      }
    },
    stale(chunks) {
      if (placed.size === 0) return;
      for (const c of chunks) dirty?.add(c);
      changed = true;
    },
    flush() {
      if (!changed || !net || !stops) return [];
      changed = false;
      const moved = new Set<number>();
      const known = new Map<number, Float32Array | null>();
      for (const [id, was] of placed) {
        if (isStop(stops, id)) continue;
        placed.delete(id);
        moved.add(was.chunk);
      }
      for (let id = 0; id < stops.flags.length; id++) {
        if (!isStop(stops, id)) continue;
        const seg = stops.seg[id] ?? NONE;
        const along = stops.along[id] ?? 0;
        const chunk = chunkAt(stops.x[id] ?? 0, stops.z[id] ?? 0);
        const was = placed.get(id);
        const station = isStationStop(stops, id);
        if (was && was.station === station && was.seg === seg && was.along === along && was.chunk === chunk && dirty !== null && !dirty.has(chunk)) continue;
        // A station's stop is its building (M6-24): nothing stands at the kerb.
        const place = station ? null : placeStopPieces(net, terrain, seg, along, nearMouths(chunk, known));
        placed.set(id, { seg, along, chunk, station, place });
        if (was && was.chunk === chunk && samePlace(was.place, place)) continue;
        moved.add(chunk);
        if (was) moved.add(was.chunk);
      }
      dirty = new Set();
      if (moved.size === 0) return [];
      const all = [...placed.values()].flatMap((p) => (p.place ? [p.place] : []));
      signs.set(all.flatMap((p) => p.pieces.filter((q) => q.kind === "sign")));
      shelters.set(all.flatMap((p) => p.pieces.filter((q) => q.kind === "shelter")));
      const lines = new Map<number, number[]>();
      for (const p of placed.values()) {
        if (!p.place) continue;
        const list = lines.get(p.chunk) ?? [];
        list.push(...p.place.clear);
        lines.set(p.chunk, list);
      }
      byChunk = new Map([...lines].map(([c, list]) => [c, Float32Array.from(list)]));
      return [...moved];
    },
    clear: (chunk) => byChunk.get(chunk) ?? null,
    place: (id) => placed.get(id)?.place ?? null,
    placeAt(roads, seg, along) {
      const own = placeStopPieces(roads, terrain, seg, along);
      const first = own?.pieces[0];
      return first ? placeStopPieces(roads, terrain, seg, along, nearMouths(chunkAt(first.x, first.z))) : null;
    },
    pick(ray, limit = Infinity) {
      if (!on()) return null;
      let best = -1;
      let nearest = limit;
      for (const [id, { place }] of placed) {
        for (const p of place?.pieces ?? []) {
          if (p.kind === "shelter" && !sheltersOn) continue;
          const e = BOXES[p.kind];
          const grow = Math.hypot(p.x - ray.ox, p.y - ray.oy, p.z - ray.oz) * BUS_STOPS.pickGrow;
          const extent: Extent = { minX: e.minX - grow, maxX: e.maxX + grow, minY: 0, maxY: e.maxY + grow, minZ: e.minZ - grow, maxZ: e.maxZ + grow };
          const d = rayBoxDistance(ray, { extent, x: p.x, y: p.y, z: p.z, angle: p.angle, sx: 1, sz: 1 }, nearest);
          if (d === null || (best >= 0 && d >= nearest)) continue;
          best = id;
          nearest = d;
        }
      }
      return best < 0 ? null : { stop: best, distance: nearest };
    },
    setShelters(next) {
      sheltersOn = next;
      showThem();
    },
    shelters: () => sheltersOn,
    setBand(next) {
      band = next;
      showThem();
    },
    setVisible(next) {
      visible = next;
      showThem();
    },
    counts: () => ({ signs: signs.shown() ? signs.count() : 0, shelters: shelters.shown() ? shelters.count() : 0 }),
    dispose() {
      parent.remove(root);
      signs.dispose();
      shelters.dispose();
      signModel.dispose();
      shelterModel.dispose();
      material.dispose();
    },
  };
}

/** A stop to draw as a ghost, and how. */
export interface StopGhost {
  place: StopPlace;
  look: "ok" | "refused" | "pending";
}

export interface StopGhostLayer {
  /** Draws `ghosts`, their shelters only with `shelters`. `key` changes whenever they do. */
  show(ghosts: readonly StopGhost[], shelters: boolean, key: string): void;
  dispose(): void;
}

/** The stop tool's ghosts: each piece in one colour over the scene, and the sidewalk it takes, drawn through what stands before it as the other tools' marks are. */
export function createStopGhostLayer(scene: Scene, height: (x: number, z: number) => number): StopGhostLayer {
  const g = BUS_STOPS.ghost;
  const signModel = stopSignGeometry();
  const shelterModel = shelterGeometry();
  const looks = (["ok", "refused", "pending"] as const).map((look) => {
    const colour = look === "refused" ? g.refused : g.ok;
    const solid = new MeshBasicNodeMaterial({ color: colour, transparent: true, opacity: look === "pending" ? g.pendingOpacity : g.opacity });
    hazeLess(solid);
    const flat = new MeshBasicNodeMaterial({ color: colour, transparent: true, opacity: g.padOpacity, depthTest: false, depthWrite: false, side: DoubleSide });
    hazeLess(flat);
    const over = (m: Mesh, order: number) => {
      m.renderOrder = order;
      m.castShadow = false;
    };
    const root = stillGroup();
    root.name = `bus stop ghosts, ${look}`;
    scene.add(root);
    const pads = new Mesh(new BufferGeometry(), flat);
    pads.frustumCulled = false;
    pads.visible = false;
    over(pads, 8.7);
    root.add(pads);
    const signs = pieceMesh(root, signModel, solid, "ghost signs", (m) => over(m, 9.1));
    const shelters = pieceMesh(root, shelterModel, solid, "ghost shelters", (m) => over(m, 9.1));
    return { look, colour, solid, flat, root, pads, signs, shelters };
  });
  let shown = "";
  return {
    show(ghosts, withShelters, key) {
      if (key === shown) return;
      shown = key;
      for (const l of looks) {
        const mine = ghosts.filter((q) => q.look === l.look).map((q) => q.place);
        const pieces = mine.flatMap((p) => p.pieces);
        l.signs.set(pieces.filter((p) => p.kind === "sign"));
        l.signs.show(true);
        l.shelters.set(pieces.filter((p) => p.kind === "shelter"));
        l.shelters.show(withShelters);
        const a = buildZoneMarks(mine.flatMap((p) => p.pads.map((corners) => ({ corners, colour: l.colour }))), height, 1, g.padLift);
        l.pads.geometry.dispose();
        l.pads.geometry = new BufferGeometry();
        l.pads.geometry.setAttribute("position", new BufferAttribute(a.positions, 3));
        l.pads.geometry.setIndex(new BufferAttribute(a.indices, 1));
        l.pads.visible = mine.length > 0;
      }
    },
    dispose() {
      for (const l of looks) {
        l.signs.dispose();
        l.shelters.dispose();
        l.pads.geometry.dispose();
        l.solid.dispose();
        l.flat.dispose();
        scene.remove(l.root);
      }
      signModel.dispose();
      shelterModel.dispose();
    },
  };
}
