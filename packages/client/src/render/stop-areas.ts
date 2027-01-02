// The ground each bus stop serves: every place within a walk of it, as a
// tint over the ground with a line round its edge. The bus stop tool shows
// every stop's, joined into one shape, and the ghost's own over them, so the
// player sees what is served and what the next stop would add. With no tool
// on, a stop under the pointer shows its own.
//
// Where two areas meet each stop takes the ground nearer to it, so nothing
// is tinted twice: a stop's part is its circle cut by the line half way to
// each stop in reach. That is a convex shape. Two parts meet along the one
// line; where it reaches the rim they can end a few tenths of a metre apart,
// since a circle is drawn with straight sides.
//
// The walk is a straight line, `modes.bus.accessMetres` long, as the split
// measures it from a zone's centre to a stop (M6-09, transit/bus-trips.ts),
// and `stationAccessMetres` to a bus station (M6-23).

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import { TRAFFIC_BALANCE } from "@city-council/sim";
import { STOP_AREAS } from "./config";
import { keepNormalUnder } from "./pipeline";
import { hazeLess } from "./sky";

export interface StopPoint {
  x: number;
  z: number;
  /** Whether it is a bus station's, which people walk further to (M6-23). */
  station?: boolean;
}

/** A stop's part of the ground: its corners in order round it, and for each whether the side from it to the next is on the circle. */
export interface StopArea {
  x: number;
  z: number;
  corners: { x: number; z: number; rim: boolean }[];
}

/**
 * The parts of the ground within `radius` of `points`, or within `stationRadius` of a bus station's, each point's the
 * ground nearer to it than to any other. Two of different reach part along the line through where their circles cross.
 * `cuts` counts the work, for a test.
 */
export function stopAreas(points: readonly StopPoint[], radius: number, cuts?: { n: number }, stationRadius = radius): StopArea[] {
  const n = STOP_AREAS.sides;
  const circle = (r: number) =>
    Array.from({ length: n }, (_, k) => {
      const a = (2 * Math.PI * k) / n;
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, rim: true };
    });
  const kerb = circle(radius);
  const wide = stationRadius === radius ? kerb : circle(stationRadius);
  const reach = (p: StopPoint): number => (p.station ? stationRadius : radius);
  const most = points.some((p) => p.station) ? Math.max(radius, stationRadius) : radius;
  const out: StopArea[] = [];
  for (const [i, p] of points.entries()) {
    const own = reach(p);
    let corners = p.station ? wide : kerb;
    // Nearest first, so the stops all about it cut it small and the rest are never looked at.
    const near = points
      .map((q, j) => ({ j, dx: q.x - p.x, dz: q.z - p.z, d2: (q.x - p.x) ** 2 + (q.z - p.z) ** 2 }))
      .filter((q) => q.j !== i && q.d2 < (own + reach(points[q.j] as StopPoint)) ** 2)
      .sort((a, b) => a.d2 - b.d2);
    for (const { j, dx, dz, d2 } of near) {
      const other = reach(points[j] as StopPoint);
      // Two at one point: the one that reaches further has the ground, or the first.
      if (d2 < 1e-6) {
        if (other > own || (other === own && j < i)) corners = [];
        continue;
      }
      // The line between them, and so between it and any stop after it, is past every corner left.
      const least = (d2 + own * own - most * most) / 2;
      if (least > 0 && (least * least) / d2 >= Math.max(0, ...corners.map((c) => c.x * c.x + c.z * c.z))) break;
      if (cuts) cuts.n++;
      corners = cut(corners, dx, dz, (d2 + own * own - other * other) / 2);
      if (corners.length < 3) break;
    }
    if (corners.length > 2) out.push({ x: p.x, z: p.z, corners: corners.map((c) => ({ x: p.x + c.x, z: p.z + c.z, rim: c.rim })) });
  }
  return out;
}

/** The part of the convex shape `corners` where x * dx + z * dz <= most. */
function cut(corners: StopArea["corners"], dx: number, dz: number, most: number): StopArea["corners"] {
  const out: StopArea["corners"] = [];
  // A corner on the line already, as where three stops' parts meet, is kept as it is and not cut again beside itself.
  const past = (c: { x: number; z: number }) => {
    const d = c.x * dx + c.z * dz - most;
    return Math.abs(d) < 1e-3 ? 0 : d;
  };
  for (const [k, a] of corners.entries()) {
    const b = corners[(k + 1) % corners.length] ?? a;
    const da = past(a);
    const db = past(b);
    // Leaving the kept side at a corner, the next side runs along the cut.
    if (da <= 0) out.push(da === 0 && db > 0 ? { ...a, rim: false } : a);
    if (da * db >= 0) continue;
    const t = da / (da - db);
    // Leaving it part way, the next side runs along the cut; coming back, along the side it was on.
    out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, rim: da < 0 ? false : a.rim });
  }
  return out;
}

/** Triangles for `areas` on the ground: `fill` over each, in rings no wider than `STOP_AREAS.step` so it follows the hills, and `edge` inside each rim. */
export function buildStopAreas(areas: readonly StopArea[], height: (x: number, z: number) => number): { positions: Float32Array; fill: Uint32Array; edge: Uint32Array } {
  const positions: number[] = [];
  const fill: number[] = [];
  const edge: number[] = [];
  const add = (x: number, z: number): number => {
    positions.push(x, height(x, z) + STOP_AREAS.lift, z);
    return positions.length / 3 - 1;
  };
  for (const { x: px, z: pz, corners } of areas) {
    const n = corners.length;
    // Filled from the stop outward, or from the middle of a part its stop is not in: a further reaching one has that ground.
    const within = corners.every((a, k) => {
      const b = corners[(k + 1) % n] ?? a;
      return (b.x - a.x) * (pz - a.z) - (b.z - a.z) * (px - a.x) >= -1e-6;
    });
    const [x, z] = within ? [px, pz] : [corners.reduce((s, c) => s + c.x, 0) / n, corners.reduce((s, c) => s + c.z, 0) / n];
    const reach = Math.max(...corners.map((c) => Math.hypot(c.x - x, c.z - z)));
    const rings = Math.max(1, Math.ceil(reach / STOP_AREAS.step));
    const middle = add(x, z);
    let inner: number[] = [];
    for (let r = 1; r <= rings; r++) {
      const ring = corners.map((c) => add(x + ((c.x - x) * r) / rings, z + ((c.z - z) * r) / rings));
      for (let k = 0; k < n; k++) {
        const l = (k + 1) % n;
        const [a = 0, b = 0, c = middle, d = middle] = [ring[k], ring[l], inner[k], inner[l]];
        if (r === 1) fill.push(middle, a, b);
        else fill.push(c, a, b, c, b, d);
      }
      inner = ring;
    }
    for (let k = 0; k < n; k++) {
      const a = corners[k];
      const b = corners[(k + 1) % n];
      if (!a?.rim || !b) continue;
      const s = 1 - STOP_AREAS.edge / Math.max(STOP_AREAS.edge * 2, Math.hypot(a.x - px, a.z - pz));
      const [p, q] = [add(a.x, a.z), add(b.x, b.z)];
      const [u, v] = [add(px + (a.x - px) * s, pz + (a.z - pz) * s), add(px + (b.x - px) * s, pz + (b.z - pz) * s)];
      edge.push(p, q, u, u, q, v);
    }
  }
  return { positions: new Float32Array(positions), fill: new Uint32Array(fill), edge: new Uint32Array(edge) };
}

export interface StopAreaLayer {
  /** Tints the ground `all` stops serve, joined, and over it the whole of `one`'s. Each is asked for only when its key changes. */
  show(all: () => readonly StopPoint[], allKey: string, one: StopPoint | null): void;
  /** Stops with their ground tinted now, and whether one's own is. */
  counts(): { all: number; one: boolean };
  dispose(): void;
}

export function createStopAreaLayer(scene: Scene, height: (x: number, z: number) => number): StopAreaLayer {
  const make = (name: string, look: { fill: number; edge: number }, order: number) => {
    const part = (what: string, opacity: number, o: number) => {
      const material = new MeshBasicNodeMaterial({ color: STOP_AREAS.colour, transparent: true, opacity, depthTest: false, depthWrite: false, side: DoubleSide });
      hazeLess(material);
      // It lies over houses and trees whose depth stays: with the tint's normals on them the occlusion drew them all near black.
      keepNormalUnder(material);
      const mesh = new Mesh(new BufferGeometry(), material);
      mesh.name = `${name} ${what}`;
      mesh.renderOrder = o;
      mesh.frustumCulled = false;
      mesh.visible = false;
      scene.add(mesh);
      return mesh;
    };
    const fill = part("fill", look.fill, order);
    const edge = part("edge", look.edge, order + 0.1);
    let areas = 0;
    return {
      set(points: readonly StopPoint[]) {
        const list = stopAreas(points, TRAFFIC_BALANCE.modes.bus.accessMetres.value, undefined, TRAFFIC_BALANCE.modes.bus.stationAccessMetres.value);
        areas = list.length;
        const a = buildStopAreas(list, height);
        const position = new BufferAttribute(a.positions, 3);
        for (const [mesh, index] of [[fill, a.fill], [edge, a.edge]] as const) {
          mesh.geometry.dispose();
          mesh.geometry = new BufferGeometry();
          mesh.visible = index.length > 0;
          if (!mesh.visible) continue;
          mesh.geometry.setAttribute("position", position);
          mesh.geometry.setIndex(new BufferAttribute(index, 1));
        }
      },
      count: () => areas,
      dispose() {
        for (const mesh of [fill, edge]) {
          scene.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as MeshBasicNodeMaterial).dispose();
        }
      },
    };
  };
  // Under every tool's marks, which start at 7.
  const every = make("bus stop areas", STOP_AREAS.all, 6);
  const single = make("bus stop area", STOP_AREAS.one, 6.5);
  let allShown = "";
  let oneShown = "";
  return {
    show(all, allKey, one) {
      if (allKey !== allShown) {
        allShown = allKey;
        every.set(allKey === "" ? [] : all());
      }
      const key = one ? `${one.x},${one.z},${one.station ?? false}` : "";
      if (key !== oneShown) {
        oneShown = key;
        single.set(one ? [one] : []);
      }
    },
    counts: () => ({ all: every.count(), one: single.count() > 0 }),
    dispose() {
      every.dispose();
      single.dispose();
    },
  };
}
