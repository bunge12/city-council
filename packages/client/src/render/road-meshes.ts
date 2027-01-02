// Roads on screen: one merged mesh per 500 m chunk for each zoom band's
// layer, built from the mirror's copy of the road graph by road-geometry.ts.
// A chunk rebuilds only when a delta says a road it draws changed.
//
// Layers by zoom band (PRD, "Zoom bands"):
// - street: road surfaces, sidewalks, lane markings, crossings and one-way
//   arrows, the marks of bus and bike lanes above Low (M6-02), the traffic
//   lights and yield signs at junctions (issue 87), and
//   sidewalks and street lights near the camera (issue 151)
// - district: road surfaces, with markings, arrows and the sidewalks near
//   the camera while it is below `ROADS.markingsBelow`
// - city: avenues and highways only, as lines of a fixed screen width
//
// The underground view (M5-09) hides every layer above but the roads that
// go below the ground, tunnels and the ramps down into them, which are kept
// in meshes of their own for it and drawn in every band over the terrain,
// with no depth test, and draws the rest as thin lines along their kerbs.
// The kerbs are built only while the view is on, a few chunks a frame,
// nearest the camera first, as the sidewalks are: built all at once, a
// 30,000 segment city held the page for about 2.5 s when the view opened.
//
// Sidewalks and street lights are a second pass per chunk, built only for
// chunks near the camera, a few each frame, and freed when it moves away
// (issue 151). A big city has millions of sidewalk vertices, and building
// them all with the roads doubled the time a 30,000 segment city took to
// show its roads.
//
// Traffic (issue #482) shows as colour on the road surfaces and the city
// band's lines, without building any geometry again: each of their vertices
// carries the id of the segment it draws (`trafficSeg`, -1 for a junction)
// and which side of it it is on (`trafficSide`, 1 where cars drive from A to
// B, -1 the other side), and their shaders read that side's colour from one
// float texture of RGBA texels, two per segment id, one a direction (#568),
// `TRAFFIC_SCALE.textureWidth` to a row. The side is interpolated across the
// road and changes sign on its centre line, so each half shows its own
// direction's load.
// A texel's alpha is how much of it covers the road's own colour: 1 for a
// segment with figures, 0 for one without. A new assignment, a new period
// or a road change writes the texture again and uploads it, one texel per
// segment; a uniform turns the colour on and off for the band and the
// overlay. The texture grows in rows as segment ids do.
//
// The renderer reads the mirror; it never writes it.

import { attribute, cameraPosition, float, floor, fract, int, ivec2, max, min, mix, positionLocal, positionWorld, step, textureLoad, uniform, vec3, vec4 } from "three/tsl";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  FloatType,
  NearestFilter,
  RGBAFormat,
  type UniformNode,
  InstancedMesh,
  LineBasicNodeMaterial,
  LineSegments,
  Mesh,
  MeshBasicNodeMaterial,
  type Node,
  type Object3D,
} from "three/webgpu";
import { ShaderStands, freeMesh } from "./free-mesh";
import { stillGroup } from "./still";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CHUNKS_PER_SIDE, CHUNK_SIZE, type Terrain } from "@city-council/sim";
import type { ZoomBand } from "../camera/zoom-band";
import { MATERIALS, ROADS, ROAD_LOOK, STREET_PROPS, TRAFFIC_SCALE, WATER } from "./config";
import { createWakeMaterial, wakeGeometry } from "./water";
import { SURFACE_HEIGHT_ATTRIBUTE, createTerrainMaterial } from "./terrain-material";
import { litMaterial, setSurface, type LitMaterial } from "./materials";
import { paintLook, portalLook, roadSurfaceLook, roadSurfacesNode, sidewalkLook } from "./road-materials";
import { hazeLess } from "./sky";
import { SHADOW_THICKNESS } from "./shadow-cascades";
import { islandTrees, ringIslandsAmong } from "./ring-islands";
import { joinInstances, type DecorInstances } from "./decor";
import {
  PROP_STRIDE,
  RoadChunks,
  WAKE_STRIDE,
  buildOutlineChunk,
  buildRoadChunk,
  buildStreetChunk,
  chunkAt,
  isBelow,
  deckLines,
  kerbRuns,
  nodeBelow,
  propsWithin,
  tileMesh,
  entersRing,
  goreOutline,
  junctionAt,
  liveNode,
  liveRoadSegment,
  linearRgb,
  neighbourhood,
  roadMask,
  type Junction,
  type DeckLine,
  type KerbRun,
  type MeshArrays,
  type RoadNet,
} from "./road-geometry";

/** What the road layer reports, for the debug panel and tests. */
export interface RoadStats {
  /** Chunks with any road mesh. */
  chunks: number;
  /** Road segments drawn, counted once per chunk they draw in. */
  segmentPieces: number;
  /** Chunks rebuilt by the last change, and since the network was shown. */
  lastRebuilt: number;
  totalRebuilt: number;
  /** Milliseconds the last change or full build took. */
  lastBuildMs: number;
  /** Traffic lights and yield signs standing, in every chunk. */
  signals: number;
  yields: number;
  /** Chunks with their sidewalks and street lights built, and the street lights in them. */
  streetChunks: number;
  lamps: number;
}

/** What `RoadLayer.junctionMarks` counts. */
export interface JunctionMarks {
  gores: number;
  paintedGores: number;
  islands: number;
  yieldEnds: number;
}

export interface RoadLayer {
  /** Draws `net` from scratch, as after a snapshot. Returns the chunks built. */
  show(net: RoadNet): number[];
  /** Rebuilds what a delta's changed rows touch. Returns the chunks rebuilt. */
  apply(nodeIds: readonly number[], segIds: readonly number[]): number[];
  /** Shows the layers for zoom band `band` with the camera `height` metres over the ground. */
  setBand(band: ZoomBand, height: number): void;
  /**
   * The underground view on or off (M5-09): roads below the ground drawn in
   * full in every band, the rest as their kerbs, and no street furniture.
   */
  setUnderground(on: boolean): void;
  /**
   * Builds the sidewalks and street lights of chunks near the camera at
   * (x, z), nearest first, for up to `budgetMs` milliseconds but at least
   * one chunk, and frees those it has left behind. Call each frame. With
   * `pixel`, the metres one pixel spans a metre from the camera, hides a
   * chunk's traffic lights and yield signs where all of them are too far for
   * their thickest part to span a pixel (#741).
   */
  update(x: number, z: number, budgetMs: number, pixel?: number): void;
  /** Chunks near the camera still waiting for their sidewalks and street lights, while they are shown. */
  pending(): number;
  stats(): RoadStats;
  /**
   * The sidewalks of the roads in and around `chunk`, where its street props may stand, and the decks of its bridges
   * and raised roads, which no street tree stands under (road-geometry.ts, `kerbRuns` and `deckLines`, M5.5-10).
   */
  kerbSides(chunk: number): { runs: KerbRun[]; decks: DeckLine[] };
  /** Where decoration must not stand in `chunk`, or null if no road is near. See `roadMask`. */
  decorMask(chunk: number): Uint8Array | null;
  /** The trees on the islands of the rings whose centre is in `chunk` (ring-islands.ts, M5.6-17), or null if none. */
  islandTrees(chunk: number): DecorInstances | null;
  /**
   * The marks the network's junctions carry, counted over all of it, for tests: the gores where a ramp meets a road,
   * those painted (`goreOutline`), the islands inside rings, and the road ends that give way to a ring with yield teeth.
   */
  junctionMarks(): JunctionMarks;
  /**
   * Each segment's traffic colours (issue #482): two texels a segment id, the direction from A to B first (#568), four floats each,
   * linear RGB and how much it covers the road's own colour, for the first
   * `segments` ids (traffic-colours.ts). Builds no geometry.
   */
  setTraffic(colours: Float32Array, segments: number): void;
  /** Whether the traffic overlay is on: the colour shows on the roads, in every band, only then. */
  setTrafficOverlay(on: boolean): void;
  /** Shows the wake round each bridge pier in the water, as the water material draws them (M5.5-06): at Balanced and High. */
  setWakes(on: boolean): void;
  /** Shows the marks in the bus and bike lanes and the lines beside them, in the street band (M6-02): at Balanced and High. */
  setLaneMarks(on: boolean): void;
  /** Whether the traffic colour shows now, for the page and tests. */
  trafficShown(): boolean;
  /** Segment `seg`'s colour in direction `dir`, A to B unless given (#568), as the shaders read it, linear RGB and cover, or null past the texture. For tests. */
  trafficTexel(seg: number, dir?: number): [number, number, number, number] | null;
  dispose(): void;
}

interface ChunkMeshes {
  meshes: Mesh[];
  /** Instanced props, which share their geometry with every chunk's. */
  props: InstancedMesh[];
  segments: number;
  signals: number;
  yields: number;
}

/** One tile of a chunk's sidewalks, and its square on the ground. */
interface SidewalkTile {
  mesh: Mesh;
  x0: number;
  z0: number;
}

/** A chunk's sidewalks and street lights. */
interface StreetMeshes {
  /** In tiles of `ROADS.sidewalks.tile` metres, each shown only near the camera. */
  sidewalks: SidewalkTile[];
  /** Holds every light in the chunk; only those near the camera are written in, `count` of them. */
  lamps: InstancedMesh | null;
  /** Every light in the chunk, `PROP_STRIDE` numbers apiece. */
  lampData: Float32Array;
  /** Where the camera was when the lights shown were chosen, or null before the first choice. */
  lampsAt: { x: number; z: number } | null;
}

/** Distance from the camera, in metres. Model matrices are the identity, so local is world. */
const distance = () => cameraPosition.distance(positionLocal);
/** Metres a vertex on a road's surface is raised over the height the road is laid at, more the further it is from the camera. What stands on the road takes the same (cyclist-meshes.ts). */
export const roadLift = () => distance().mul(ROADS.lift.perMetre).add(ROADS.lift.base);

const TEXTURE_WIDTH = TRAFFIC_SCALE.textureWidth;

/** A texture of `rows` rows of segment colours, all clear. */
function trafficTexture(rows: number): DataTexture {
  const t = new DataTexture(new Float32Array(TEXTURE_WIDTH * rows * 4), TEXTURE_WIDTH, rows, RGBAFormat, FloatType);
  t.name = "traffic colours";
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** The traffic colour's texture and switch, shared by every road material that shows it. */
interface TrafficNodes {
  texture: DataTexture;
  /** Reads the texel of the vertex's segment; its `value` is swapped when the texture grows. */
  texel: ReturnType<typeof textureLoad>;
  /** 1 while the colour shows, 0 otherwise. */
  on: UniformNode<"float", number>;
}

function trafficNodes(): TrafficNodes {
  const texture = trafficTexture(1);
  // The id is the same at every corner of a triangle; rounded, so a value interpolated a hair off still names it.
  const id = floor(attribute<"float">("trafficSeg", "float").add(0.5));
  // The texel of the side the fragment is on (#568): A to B's where the side is 0 or more, the other's below it.
  const back = step(0, attribute<"float">("trafficSide", "float")).mul(-1).add(1);
  const safe = max(id, 0).mul(2).add(back);
  const row = floor(safe.div(TEXTURE_WIDTH));
  const col = safe.sub(row.mul(TEXTURE_WIDTH));
  const texel = textureLoad(texture, ivec2(int(col), int(row)));
  return { texture, texel, on: uniform(0) };
}

/**
 * The road's own colour, or its segment's traffic colour over it while the
 * colour shows. A junction (id -1) keeps its own. A way the jams ahead slow
 * (texel alpha 2, M5.7-12) has stripes of `TRAFFIC_SCALE.spill.colour`
 * across it, along the map's diagonal, so they read the same on a road at
 * any heading.
 */
function trafficColour(t: TrafficNodes, own: Node<"vec3"> = attribute<"vec3">("color", "vec3")) {
  const look = TRAFFIC_SCALE.spill;
  const stripeRgb = linearRgb(look.colour);
  const along = positionWorld.x.add(positionWorld.z).mul(1 / look.metres);
  const stripe = step(fract(along), float(look.width)).mul(step(1.5, t.texel.a));
  const shown = mix(t.texel.rgb, vec3(stripeRgb[0] ?? 0, stripeRgb[1] ?? 0, stripeRgb[2] ?? 0), stripe);
  return vec4(mix(own, shown, trafficCover(t)), 1);
}

/** How much of a road the traffic colour covers: 1 where it shows, 0 where the road keeps its own. Alpha 2, a striped way, covers as 1 does. */
function trafficCover(t: TrafficNodes): Node<"float"> {
  const id = floor(attribute<"float">("trafficSeg", "float").add(0.5));
  return min(t.texel.a, 1).mul(step(0, id)).mul(t.on) as unknown as Node<"float">;
}

function surfaceMaterial(traffic: TrafficNodes): LitMaterial {
  // The vertex colours are mixed in `colorNode`, with the traffic colour, rather than multiplied in by three.
  const m = litMaterial({ vertexColors: false });
  // Worn asphalt round the road's own colour at Balanced and High, under the traffic colour (M5.5-07). The
  // traffic side is how far across the road the vertex is, so the wheel tracks fall in each lane.
  const look = roadSurfaceLook(attribute<"vec3">("color", "vec3"), attribute<"float">("trafficSide", "float"));
  m.colorNode = trafficColour(traffic, look.colour);
  // Under the traffic colour the road is the overlay's flat finish, not the asphalt's sheen.
  const cover = trafficCover(traffic);
  setSurface(m, mix(look.roughness, float(MATERIALS.roadSurface.roughness), cover), look.metalness.mul(float(1).sub(cover)));
  m.name = "road surface";
  // The traffic colour is an overlay's, hazed less where it shows (M5.5-03).
  hazeLess(m, trafficCover(traffic));
  m.positionNode = positionLocal.add(vec3(0, roadLift(), 0));
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = -2;
  return m;
}

/** Sidewalks: lit like the surface, and offset over it as the markings are, which never overlap them. */
function sidewalkMaterial(): LitMaterial {
  // The vertex colours go through the look (M5.5-07), so three leaves them out.
  const m = litMaterial({ vertexColors: false });
  m.name = "sidewalks";
  const look = sidewalkLook(attribute<"vec3">("color", "vec3"));
  m.colorNode = vec4(look.colour, 1);
  setSurface(m, look.roughness);
  m.positionNode = positionLocal.add(vec3(0, roadLift(), 0));
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -4;
  return m;
}

/**
 * Lane paint. At Low it is unlit, its own colour whatever the light: a lit
 * material with no colour of its own, its vertex colour emitted. With the
 * road surfaces on (M5.5-07) it is lit like the asphalt it lies on, so it
 * darkens in a building's shadow, and worn by its segment's `paintWear`.
 */
function markingMaterial(): LitMaterial {
  const m = litMaterial({ vertexColors: false });
  const own = attribute<"vec3">("color", "vec3");
  const on = roadSurfacesNode();
  m.colorNode = vec4(paintLook(own, attribute<"float">("paintWear", "float")).mul(on), 1);
  m.emissiveNode = own.mul(float(1).sub(on));
  setSurface(m, ROAD_LOOK.paint.roughness);
  m.name = "road markings";
  m.positionNode = positionLocal.add(vec3(0, roadLift(), 0));
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -4;
  return m;
}

/** The underground view's kerbs: thin unlit lines, lifted off the ground as the surface is. */
function outlineMaterial(): LineBasicNodeMaterial {
  const m = new LineBasicNodeMaterial({ vertexColors: true });
  m.name = "road outlines";
  m.positionNode = positionLocal.add(vec3(0, roadLift(), 0));
  return m;
}

function lineMaterial(traffic: TrafficNodes): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ vertexColors: false });
  m.colorNode = trafficColour(traffic);
  m.name = "road lines";
  hazeLess(m, trafficCover(traffic));
  const side = attribute<"vec2">("lineSide", "vec2");
  const half = attribute<"float">("lineHalfWidth", "float");
  const width = max(half, distance().mul(ROADS.cityLines.perMetre));
  m.positionNode = positionLocal.add(vec3(side.x.mul(width), roadLift(), side.y.mul(width)));
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = -2;
  return m;
}

/** A prop part's finish where the materials are physically based (`STREET_PROPS.finishes`, M5.5-10). */
type PropFinish = keyof typeof STREET_PROPS.finishes;

/**
 * Paints every vertex of `g` one colour, as a `color` attribute, with its part's finish, roughness and metalness, as
 * a `propFinish` attribute the prop material reads above Low (M5.5-10), and drops its uvs.
 */
export function paint(g: BufferGeometry, hex: number, finish: PropFinish = "pole"): BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  if (flat !== g) g.dispose();
  flat.deleteAttribute("uv");
  const c = new Color(hex);
  const f = STREET_PROPS.finishes[finish];
  const n = flat.getAttribute("position").count;
  const colors = new Float32Array(n * 3);
  const finishes = new Float32Array(n * 2);
  for (let v = 0; v < n; v++) {
    colors.set([c.r, c.g, c.b], v * 3);
    finishes.set([f.roughness, f.metalness], v * 2);
  }
  flat.setAttribute("color", new BufferAttribute(colors, 3));
  flat.setAttribute("propFinish", new BufferAttribute(finishes, 2));
  return flat;
}

/**
 * The material every road and street prop draws with: its vertex colours, and above Low each part's finish
 * (`propFinish`, M5.5-10). Lambert at Low leaves the finish out, so the props draw there as they did.
 */
export function createPropMaterial(): LitMaterial {
  const m = litMaterial({ vertexColors: true });
  m.name = "road props";
  const finish = attribute<"vec2">("propFinish", "vec2");
  setSurface(m, finish.x, finish.y);
  return m;
}

export function merged(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts);
  if (!g) throw new Error("prop geometry parts do not match");
  for (const p of parts) p.dispose();
  return g;
}

/**
 * A flat plate of corners `points` (x, y pairs in its plane, in order round
 * it), facing +z at depth `z`, with a back facing -z just behind it.
 */
function plate(points: readonly number[], z: number, front: number, back: number): BufferGeometry[] {
  // The face is a painted sign; its back bare metal.
  const faces: BufferGeometry[] = [];
  for (const [dz, hex, flip] of [
    [z, front, false],
    [z - 0.02, back, true],
  ] as const) {
    const pos: number[] = [];
    const n = points.length / 2;
    for (let k = 1; k + 1 < n; k++) {
      const tri = [0, k, k + 1];
      if (flip) tri.reverse();
      for (const v of tri) pos.push(points[v * 2] ?? 0, points[v * 2 + 1] ?? 0, dz);
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
    g.computeVertexNormals();
    faces.push(paint(g, hex, flip ? "pole" : "sign"));
  }
  return faces;
}

/**
 * A traffic light: a pole at the origin, a mast arm reaching along -x over
 * the road, and a signal head at its end and one on the pole, both facing
 * +z, toward the traffic they control.
 */
/** A signal head's housing, metres across: the widest part of a traffic light. */
const HOUSING_WIDTH = 0.4;

function signalGeometry(): BufferGeometry {
  const s = ROADS.props.signal;
  const top = s.poleHeight;
  const head = (x: number, y: number) => [
    paint(new BoxGeometry(HOUSING_WIDTH, 1.1, 0.3).translate(x, y, 0), s.housing, "housing"),
    paint(new BoxGeometry(0.32, 1.0, 0.04).translate(x, y, 0.16), s.head, "housing"),
    paint(new BoxGeometry(0.2, 0.2, 0.04).translate(x, y + 0.32, 0.19), s.red, "lens"),
    paint(new BoxGeometry(0.2, 0.2, 0.04).translate(x, y, 0.19), s.amber, "lens"),
    paint(new BoxGeometry(0.2, 0.2, 0.04).translate(x, y - 0.32, 0.19), s.green, "lens"),
  ];
  return merged([
    paint(new CylinderGeometry(0.11, 0.14, top, 6, 1, true).translate(0, top / 2, 0), s.pole),
    paint(new BoxGeometry(s.mast, 0.14, 0.14).translate(-s.mast / 2, top - 0.25, 0), s.pole),
    ...head(-s.mast + 0.4, top - 0.95),
    ...head(-0.32, 3.0),
  ]);
}

/**
 * Each kind of prop's widest part, metres, for the shadow cascades
 * (`SHADOW_THICKNESS`): a signal's head and a yield sign's plate. Their poles
 * and arms are thinner still.
 */
const PROP_THICKNESS = { signals: HOUSING_WIDTH, yields: ROADS.props.yield.size } as const;

/** A yield sign: a post at the origin and a red and white triangle, point down, facing +z. */
function yieldGeometry(): BufferGeometry {
  const y = ROADS.props.yield;
  const r = y.size / Math.sqrt(3);
  const c = y.poleHeight + r / 2;
  // A triangle of side `size` about (0, c), point down; the inner one is white.
  const tri = (k: number) => [-(y.size / 2) * k, c + (r / 2) * k, 0, c - r * k, (y.size / 2) * k, c + (r / 2) * k];
  return merged([
    paint(new CylinderGeometry(0.04, 0.04, c, 5, 1, true).translate(0, c / 2, -0.06), y.pole),
    ...plate(tri(1), 0, y.red, y.back),
    ...plate(tri(0.55), 0.01, y.white, y.back),
  ]);
}

/**
 * A street light: a pole at the origin and an arm reaching along +x, over
 * the road, with the lamp's head at its end and the lens under it.
 */
function lampGeometry(): BufferGeometry {
  const l = ROADS.lamps;
  const top = l.poleHeight;
  return merged([
    paint(new CylinderGeometry(0.08, 0.12, top, 5, 1, true).translate(0, top / 2, 0), l.pole),
    paint(new BoxGeometry(l.arm, 0.1, 0.1).translate(l.arm / 2, top - 0.1, 0), l.pole),
    paint(new BoxGeometry(0.7, 0.18, 0.32).translate(l.arm, top - 0.12, 0), l.head, "housing"),
    paint(new BoxGeometry(0.56, 0.04, 0.24).translate(l.arm, top - 0.23, 0), l.lens, "lens"),
  ]);
}

/**
 * A fire hydrant (M5.5-10): a barrel on a flange at the origin, a bonnet with
 * its operating nut, and an outlet each side and a larger one facing +z,
 * toward the road, each capped.
 */
export function hydrantGeometry(): BufferGeometry {
  const h = STREET_PROPS.hydrants;
  const top = h.height;
  const barrel = top * 0.72;
  return merged([
    paint(new CylinderGeometry(0.16, 0.17, 0.06, 8, 1).translate(0, 0.03, 0), h.body, "enamel"),
    paint(new CylinderGeometry(0.12, 0.13, barrel, 8, 1, true).translate(0, barrel / 2, 0), h.body, "enamel"),
    paint(new CylinderGeometry(0.15, 0.15, 0.05, 8, 1).translate(0, barrel, 0), h.body, "enamel"),
    paint(new CylinderGeometry(0.04, 0.13, top - barrel, 8, 1).translate(0, (top + barrel) / 2, 0), h.body, "enamel"),
    paint(new CylinderGeometry(0.03, 0.03, 0.06, 5, 1).translate(0, top + 0.03, 0), h.cap, "pole"),
    paint(new CylinderGeometry(0.045, 0.045, 0.26, 6, 1).rotateZ(Math.PI / 2).translate(0, barrel * 0.72, 0), h.body, "enamel"),
    paint(new CylinderGeometry(0.05, 0.05, 0.03, 6, 1).rotateZ(Math.PI / 2).translate(0.14, barrel * 0.72, 0), h.cap, "pole"),
    paint(new CylinderGeometry(0.05, 0.05, 0.03, 6, 1).rotateZ(Math.PI / 2).translate(-0.14, barrel * 0.72, 0), h.cap, "pole"),
    paint(new CylinderGeometry(0.065, 0.065, 0.12, 6, 1).rotateX(Math.PI / 2).translate(0, barrel * 0.6, 0.12), h.body, "enamel"),
    paint(new CylinderGeometry(0.075, 0.075, 0.03, 6, 1).rotateX(Math.PI / 2).translate(0, barrel * 0.6, 0.19), h.cap, "pole"),
  ]);
}

/** Furthest a vertex moves in the shader, in metres, so frustum culling allows for it. */
const SHADER_REACH = 40;

function geometryOf(a: MeshArrays): BufferGeometry | null {
  if (a.indices.length === 0) return null;
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(a.positions, 3));
  g.setAttribute("color", new BufferAttribute(a.colors, 3));
  if (a.normals.length > 0) g.setAttribute("normal", new BufferAttribute(a.normals, 3));
  if (a.sides.length > 0) {
    g.setAttribute("lineSide", new BufferAttribute(a.sides, 2));
    g.setAttribute("lineHalfWidth", new BufferAttribute(a.halves, 1));
  }
  if (a.wears.length > 0) g.setAttribute("paintWear", new BufferAttribute(a.wears, 1));
  if (a.segs.length > 0) {
    g.setAttribute("trafficSeg", new BufferAttribute(a.segs, 1));
    g.setAttribute("trafficSide", new BufferAttribute(a.trafficSides, 1));
  }
  g.setIndex(new BufferAttribute(a.indices, 1));
  g.computeBoundingSphere();
  if (g.boundingSphere) g.boundingSphere.radius += SHADER_REACH;
  return g;
}

export function createRoadLayer(terrain: Terrain, parent: Object3D): RoadLayer {
  const roots = { surface: stillGroup(), sidewalks: stillGroup(), markings: stillGroup(), laneMarks: stillGroup(), lines: stillGroup(), props: stillGroup(), wakes: stillGroup() };
  roots.surface.name = "road surfaces";
  roots.sidewalks.name = "sidewalks";
  roots.markings.name = "road markings";
  roots.laneMarks.name = "bus and bike lane marks";
  roots.lines.name = "road lines";
  roots.props.name = "road props";
  roots.wakes.name = "pier wakes";
  // The roads below the ground, and the kerbs of the rest, for the underground view (M5-09).
  const below = { surface: stillGroup(), markings: stillGroup(), laneMarks: stillGroup(), lines: stillGroup() };
  below.surface.name = "road surfaces below ground";
  below.markings.name = "road markings below ground";
  below.laneMarks.name = "bus and bike lane marks below ground";
  below.lines.name = "road lines below ground";
  const outlines = stillGroup();
  outlines.name = "road outlines";
  outlines.visible = false;
  for (const r of [...Object.values(roots), ...Object.values(below), outlines]) parent.add(r);
  const traffic = trafficNodes();
  /** Segment ids the texture has colours for, and whether the overlay is on. */
  let trafficSegments = 0;
  let trafficOverlay = false;
  const materials = { surface: surfaceMaterial(traffic), sidewalks: sidewalkMaterial(), markings: markingMaterial(), lines: lineMaterial(traffic) };
  // Their own, so the underground view can draw them over the terrain that hides them.
  const belowMaterials = { surface: surfaceMaterial(traffic), markings: markingMaterial(), lines: lineMaterial(traffic) };
  const kerbMaterial = outlineMaterial();
  // Portals are lit walls, not road: no lift off the ground, which would float them.
  const portalMaterial = litMaterial({ vertexColors: false });
  portalMaterial.name = "tunnel portals";
  const portal = portalLook(attribute<"vec3">("color", "vec3"));
  portalMaterial.colorNode = vec4(portal.colour, 1);
  setSurface(portalMaterial, portal.roughness);
  // The earth a portal is set into is coloured as the ground is. Made when the first portal is drawn.
  let coverMaterial: LitMaterial | null = null;
  const propMaterial = createPropMaterial();
  const propGeometries = { signals: signalGeometry(), yields: yieldGeometry(), lamps: lampGeometry() };
  /** The wakes' quad and material (M5.5-06), made when the first pier in the water is drawn. */
  let wakeParts: { geometry: BufferGeometry; material: LitMaterial } | null = null;
  let wakesOn = false;
  let laneMarksOn = false;

  /** One instanced quad for each pier in `data` (`WAKE_STRIDE` numbers apiece), turned to the current and scaled by the pier, or null when there are none. */
  function wakesOf(data: Float32Array): InstancedMesh | null {
    const count = data.length / WAKE_STRIDE;
    if (count === 0) return null;
    wakeParts ??= { geometry: wakeGeometry(), material: createWakeMaterial() };
    const mesh = new InstancedMesh(wakeParts.geometry, wakeParts.material, count);
    // The quad's x runs downstream: a turn about y by minus the current's angle.
    const c = Math.cos(-WATER.wake.current);
    const s = Math.sin(-WATER.wake.current);
    const y = terrain.waterLevel + WATER.wake.lift;
    const m = mesh.instanceMatrix.array;
    for (let k = 0; k < count; k++) {
      const o = k * WAKE_STRIDE;
      const r = data[o + 2] ?? 1;
      m.set([c * r, 0, -s * r, 0, 0, r, 0, 0, s * r, 0, c * r, 0, data[o] ?? 0, y, data[o + 1] ?? 0, 1], k * 16);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    // Over the water, which draws at 1, under the roads at 2.
    mesh.renderOrder = 1.5;
    mesh.receiveShadow = true;
    return mesh;
  }

  /** Stands the first `count` instances of `mesh` at the first `count` props in `data`. */
  function place(mesh: InstancedMesh, data: Float32Array, count: number): void {
    const m = mesh.instanceMatrix.array;
    for (let k = 0; k < count; k++) {
      const o = k * PROP_STRIDE;
      const yaw = data[o + 3] ?? 0;
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      m.set([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, data[o] ?? 0, data[o + 1] ?? 0, data[o + 2] ?? 0, 1], k * 16);
    }
    mesh.count = count;
    // Only the rows written: a chunk's lights are chosen again as the camera moves (issue 264).
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, count * 16);
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** One instanced mesh of `kind` standing at each prop in `data`, or null when there are none. */
  function instanced(kind: keyof typeof propGeometries, data: Float32Array): InstancedMesh | null {
    const count = data.length / PROP_STRIDE;
    if (count === 0) return null;
    const mesh = new InstancedMesh(propGeometries[kind], propMaterial, count);
    mesh.name = kind;
    // Lights and signs stand up off the road, so they cast shadows as trees do.
    // Street lights cast none: a big city has a hundred thousand of them.
    mesh.castShadow = kind !== "lamps";
    // Its widest part, so a shadow cascade whose texels are wider leaves it out: there its shadow would only speckle.
    if (kind !== "lamps") mesh.userData[SHADOW_THICKNESS] = PROP_THICKNESS[kind];
    mesh.receiveShadow = true;
    // A turn about y and a move, written straight into the matrix: a street
    // light per 17 m of road makes this the most instances a chunk sets.
    place(mesh, data, count);
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  const index = new RoadChunks();
  const chunks: (ChunkMeshes | null)[] = new Array<ChunkMeshes | null>(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE).fill(null);
  const stands = new ShaderStands();
  /** Each chunk's kerbs, built while the underground view is on, null where it has none or they are not built. */
  const kerbs: (LineSegments | null)[] = new Array<LineSegments | null>(chunks.length).fill(null);
  /** Whether chunk `c`'s kerbs are built for the network as it is, even when it has none to draw. */
  const kerbsBuilt: boolean[] = new Array<boolean>(chunks.length).fill(false);
  let underground = false;
  let band: ZoomBand = "city";
  let height = Infinity;
  let net: RoadNet | null = null;
  /** Each segment's sidewalks and deck for the street props, worked out when first asked for and dropped when it changes. */
  const sides = new Map<number, { runs: KerbRun[]; decks: DeckLine[] }>();
  /** Junctions of the network as it is now, for the decoration mask. */
  let current: (node: number) => Junction | null = () => null;
  let stats: RoadStats = { chunks: 0, segmentPieces: 0, lastRebuilt: 0, totalRebuilt: 0, lastBuildMs: 0, signals: 0, yields: 0, streetChunks: 0, lamps: 0 };
  const street: (StreetMeshes | null)[] = new Array<StreetMeshes | null>(chunks.length).fill(null);
  /** Whether sidewalks show at all: in the street band, and the district band below `ROADS.markingsBelow`. */
  let streetShown = false;
  /** Where the camera was at the last `update`, across the ground. */
  let eye: { x: number; z: number } | null = null;
  /** Ground distance from the camera to the nearest point of chunk `c`, squared. */
  const reach = (c: number): number => {
    if (!eye) return Infinity;
    const cx = ((c % CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const cz = (Math.floor(c / CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const dx = Math.max(0, Math.abs(eye.x - cx) - CHUNK_SIZE / 2);
    const dz = Math.max(0, Math.abs(eye.z - cz) - CHUNK_SIZE / 2);
    return dx * dx + dz * dz;
  };
  const hasRoads = (c: number) => (index.chunkSegs[c]?.size ?? 0) > 0 || (index.chunkNodes[c]?.size ?? 0) > 0;
  /** Chunks near the camera with roads and no street furniture yet, nearest first. */
  const wanted = (): number[] => {
    if (!streetShown || !net) return [];
    const within = ROADS.sidewalks.buildWithin * ROADS.sidewalks.buildWithin;
    const out: number[] = [];
    for (let c = 0; c < chunks.length; c++) if (!street[c] && hasRoads(c) && reach(c) <= within) out.push(c);
    return out.sort((a, b) => reach(a) - reach(b) || a - b);
  };

  function clearStreet(c: number): void {
    const old = street[c];
    if (!old) return;
    for (const t of old.sidewalks) {
      freeMesh(t.mesh);
    }
    if (old.lamps) {
      old.lamps.removeFromParent();
      old.lamps.dispose();
    }
    street[c] = null;
  }

  function buildStreet(c: number): void {
    clearStreet(c);
    if (!net) return;
    const g = buildStreetChunk(net, terrain, c, index.chunkSegs[c] ?? [], index.chunkNodes[c] ?? [], current);
    const name = `${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
    const size = ROADS.sidewalks.tile;
    const x0 = (c % CHUNKS_PER_SIDE) * CHUNK_SIZE;
    const z0 = Math.floor(c / CHUNKS_PER_SIDE) * CHUNK_SIZE;
    const sidewalks: SidewalkTile[] = [];
    for (const tile of tileMesh(g.sidewalks, x0, z0, size, Math.ceil(CHUNK_SIZE / size))) {
      const geometry = geometryOf(tile.arrays);
      if (!geometry) continue;
      const mesh = new Mesh(geometry, materials.sidewalks);
      mesh.name = `sidewalks ${name} ${tile.col},${tile.row}`;
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = 2;
      mesh.receiveShadow = true;
      roots.sidewalks.add(mesh);
      stands.keep(mesh);
      sidewalks.push({ mesh, x0: x0 + tile.col * size, z0: z0 + tile.row * size });
    }
    const lamps = instanced("lamps", g.lamps);
    if (lamps) {
      lamps.name = `lamps ${name}`;
      roots.props.add(lamps);
    }
    // An empty entry still marks the chunk built, so it is not tried again each frame.
    const built: StreetMeshes = { sidewalks, lamps, lampData: g.lamps, lampsAt: null };
    street[c] = built;
    showNear(built);
  }

  /** How far the camera moves before a chunk's street lights are chosen again, in metres. */
  const LAMPS_EVERY = 10;
  /** Scratch for the street lights shown in a chunk. */
  let nearLamps = new Float32Array(0);

  /**
   * Shows only the parts of `s` within `ROADS.sidewalks.drawWithin` of the
   * camera across the ground: the sidewalk tiles with any of their square
   * that near, and the street lights standing that near (issue 264). A
   * software renderer pays for every vertex it is given, drawn or not.
   */
  function showNear(s: StreetMeshes): void {
    if (!eye) return;
    const r = ROADS.sidewalks.drawWithin;
    const size = ROADS.sidewalks.tile;
    for (const t of s.sidewalks) {
      const dx = Math.max(0, t.x0 - eye.x, eye.x - (t.x0 + size));
      const dz = Math.max(0, t.z0 - eye.z, eye.z - (t.z0 + size));
      t.mesh.visible = dx * dx + dz * dz <= r * r;
    }
    if (!s.lamps) return;
    if (s.lampsAt && Math.hypot(s.lampsAt.x - eye.x, s.lampsAt.z - eye.z) < LAMPS_EVERY) return;
    if (nearLamps.length < s.lampData.length) nearLamps = new Float32Array(s.lampData.length);
    const n = propsWithin(s.lampData, eye.x, eye.z, r, nearLamps);
    const all = s.lampData.length / PROP_STRIDE;
    // None then and none now, or all then and all now: the same lights, so nothing to send.
    if (!(s.lampsAt && n === s.lamps.count && (n === 0 || n === all))) place(s.lamps, nearLamps, n);
    s.lampsAt = { x: eye.x, z: eye.z };
  }

  /**
   * Hides each chunk's traffic lights and yield signs where the nearest point
   * of the chunk, across the ground, is further than their thickest part
   * (`PROP_THICKNESS`) spans one pixel, `pixel` metres a pixel at a metre's
   * distance: there each is a sliver under a pixel wide, as street lights
   * are past `ROADS.sidewalks.drawWithin`. In the 500,000 resident city they
   * were most of a downtown frame's triangles, nearly all of them over a
   * kilometre off (#741). Whole chunks, so a pan shows or hides a few meshes
   * now and then and changes no instance, and the cascades whose texels are
   * wider than a prop leave it out of their maps and their signatures alike.
   */
  function showSpanning(pixel: number): void {
    for (let c = 0; c < chunks.length; c++) {
      const ch = chunks[c];
      if (!ch) continue;
      const d = reach(c);
      for (const mesh of ch.props) {
        const thick: unknown = mesh.userData[SHADOW_THICKNESS];
        if (typeof thick !== "number") continue;
        const far = thick / pixel;
        mesh.visible = d <= far * far;
      }
    }
  }

  function clear(c: number): void {
    const old = chunks[c];
    if (!old) return;
    for (const mesh of old.meshes) {
      freeMesh(mesh);
    }
    for (const mesh of old.props) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    chunks[c] = null;
  }

  function build(c: number, junctions: (node: number) => Junction | null): void {
    clear(c);
    if (!net) return;
    const segs = index.chunkSegs[c] ?? new Set<number>();
    const nodes = index.chunkNodes[c] ?? new Set<number>();
    if (segs.size === 0 && nodes.size === 0) return;
    // The roads below the ground in meshes of their own, which the underground view draws in every band (M5-09).
    const graph = net;
    const lowSegs = [...segs].filter((s) => isBelow(graph, s));
    const lowNodes = [...nodes].filter((n) => nodeBelow(graph, n));
    const hasLow = lowSegs.length > 0 || lowNodes.length > 0;
    const g = hasLow
      ? buildRoadChunk(net, terrain, c, [...segs].filter((s) => !isBelow(graph, s)), [...nodes].filter((n) => !nodeBelow(graph, n)), junctions)
      : buildRoadChunk(net, terrain, c, segs, nodes, junctions);
    const low = hasLow ? buildRoadChunk(net, terrain, c, lowSegs, lowNodes, junctions) : null;
    const meshes: Mesh[] = [];
    for (const [geometryOfLayer, parents, mats, suffix] of [
      [g, roots, materials, ""],
      [low, below, belowMaterials, " below"],
    ] as const) {
      if (!geometryOfLayer) continue;
      for (const layer of ["surface", "markings", "laneMarks", "lines"] as const) {
        const geometry = geometryOf(geometryOfLayer[layer]);
        if (!geometry) continue;
        // The lane marks are paint as the rest is, in a mesh of their own so Low and the district band leave them out (M6-02).
        const paint = layer === "markings" || layer === "laneMarks";
        const mesh = new Mesh(geometry, paint ? mats.markings : mats[layer]);
        mesh.name = `${layer}${suffix} ${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
        mesh.matrixAutoUpdate = false;
        // Over the terrain and the water, which draws after the terrain. Below the ground, markings after the surface they lie on.
        mesh.renderOrder = suffix !== "" && paint ? 3 : 2;
        // Road surfaces and their paint take the sun's shadows. They cast none: they lie flat on the ground.
        mesh.receiveShadow = layer !== "lines";
        parents[layer].add(mesh);
        stands.keep(mesh);
        meshes.push(mesh);
      }
    }
    // A tunnel's portals stand on the ground, so they hide with the roads on it in the underground view, which draws the tunnel's own road over everything.
    for (const parts of [g, low]) {
      const geometry = parts ? geometryOf(parts.portals) : null;
      if (!geometry) continue;
      const mesh = new Mesh(geometry, portalMaterial);
      mesh.name = `portals ${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      roots.surface.add(mesh);
      stands.keep(mesh);
      meshes.push(mesh);
    }
    for (const parts of [g, low]) {
      const geometry = parts ? geometryOf(parts.cover) : null;
      if (!geometry) continue;
      // The terrain material colours by the height of the surface a vertex is on: here, its own.
      const p = parts?.cover.positions ?? new Float32Array();
      const heights = new Float32Array(p.length / 3);
      for (let i = 0; i < heights.length; i++) heights[i] = p[i * 3 + 1] ?? 0;
      geometry.setAttribute(SURFACE_HEIGHT_ATTRIBUTE, new BufferAttribute(heights, 1));
      if (!coverMaterial) {
        coverMaterial = createTerrainMaterial(terrain);
        // Not "terrain": that names the ground's own material, which the page and its tests look for.
        coverMaterial.name = "portal earth";
      }
      const mesh = new Mesh(geometry, coverMaterial);
      mesh.name = `portal cover ${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      roots.surface.add(mesh);
      stands.keep(mesh);
      meshes.push(mesh);
    }
    // Signals and yields at junctions in a tunnel too: hidden by the ground, but counted.
    const joined = (kind: "signals" | "yields"): Float32Array => {
      const a = g[kind];
      const b = low?.[kind];
      if (!b || b.length === 0) return a;
      const out = new Float32Array(a.length + b.length);
      out.set(a);
      out.set(b, a.length);
      return out;
    };
    const signalsData = joined("signals");
    const yieldsData = joined("yields");
    const props: InstancedMesh[] = [];
    for (const [kind, data] of [
      ["signals", signalsData],
      ["yields", yieldsData],
    ] as const) {
      const mesh = instanced(kind, data);
      if (!mesh) continue;
      mesh.name = `${kind} ${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
      roots.props.add(mesh);
      props.push(mesh);
    }
    // Piers stand only under bridges, which are never below the ground.
    const wakes = wakesOf(g.wakes);
    if (wakes) {
      wakes.name = `wakes ${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
      roots.wakes.add(wakes);
      props.push(wakes);
    }
    const signals = signalsData.length / PROP_STRIDE;
    const yields = yieldsData.length / PROP_STRIDE;
    if (meshes.length > 0 || props.length > 0) chunks[c] = { meshes, props, segments: g.segments + (low?.segments ?? 0), signals, yields };
  }

  function clearKerbs(c: number): void {
    kerbsBuilt[c] = false;
    const old = kerbs[c];
    if (!old) return;
    freeMesh(old);
    kerbs[c] = null;
  }

  /** Chunks with roads whose kerbs the underground view still waits for, nearest the camera first. */
  function kerbsWanted(): number[] {
    if (!underground || !net) return [];
    const out: number[] = [];
    for (let c = 0; c < chunks.length; c++) if (!kerbsBuilt[c] && hasRoads(c)) out.push(c);
    return out.sort((a, b) => reach(a) - reach(b) || a - b);
  }

  /** Builds chunk `c`'s kerbs for the underground view. */
  function buildKerbs(c: number, junctions: (node: number) => Junction | null): void {
    clearKerbs(c);
    if (!net) return;
    kerbsBuilt[c] = true;
    const geometry = geometryOf(buildOutlineChunk(net, terrain, c, index.chunkSegs[c] ?? [], index.chunkNodes[c] ?? [], junctions));
    if (!geometry) return;
    const lines = new LineSegments(geometry, kerbMaterial);
    lines.name = `outlines ${c % CHUNKS_PER_SIDE},${Math.floor(c / CHUNKS_PER_SIDE)}`;
    lines.matrixAutoUpdate = false;
    // After the tunnels, which the view draws over the terrain, so a street over a tunnel still shows.
    lines.renderOrder = 4;
    outlines.add(lines);
    kerbs[c] = lines;
  }

  /** Which layers show, for the band, the camera's height and the underground view. */
  function showLayers(): void {
    const marked = band !== "city" && height < ROADS.markingsBelow;
    streetShown = marked;
    roots.surface.visible = band !== "city" && !underground;
    roots.sidewalks.visible = marked && !underground;
    roots.markings.visible = marked && !underground;
    roots.laneMarks.visible = laneMarksOn && band === "street" && !underground;
    roots.lines.visible = band === "city" && !underground;
    roots.props.visible = band === "street" && !underground;
    roots.wakes.visible = wakesOn && band !== "city" && !underground;
    // A tunnel's surface in every band while the view is on, so even a street shows from the city band.
    below.surface.visible = band !== "city" || underground;
    below.markings.visible = marked;
    below.laneMarks.visible = laneMarksOn && band === "street";
    below.lines.visible = band === "city";
    outlines.visible = underground;
    // Traffic shows as colour on the roads, and on the city band's lines, only with the overlay on (PRD, "Zoom bands").
    traffic.on.value = trafficOverlay ? 1 : 0;
  }

  /** Junctions computed once per batch: the network does not change while a batch builds. */
  function junctionCache(current: RoadNet): (node: number) => Junction | null {
    const cache = new Map<number, Junction | null>();
    const at = (node: number): Junction | null => {
      let j = cache.get(node);
      if (j === undefined) {
        j = junctionAt(current, node, at);
        cache.set(node, j);
      }
      return j;
    };
    return at;
  }

  function counts(): Pick<RoadStats, "chunks" | "segmentPieces" | "signals" | "yields"> {
    let n = 0;
    let pieces = 0;
    let signals = 0;
    let yields = 0;
    for (const c of chunks) {
      if (!c) continue;
      n++;
      pieces += c.segments;
      signals += c.signals;
      yields += c.yields;
    }
    return { chunks: n, segmentPieces: pieces, signals, yields };
  }

  function streetCounts(): Pick<RoadStats, "streetChunks" | "lamps"> {
    let n = 0;
    let lamps = 0;
    for (const c of street) {
      if (!c) continue;
      n++;
      lamps += c.lampData.length / PROP_STRIDE;
    }
    return { streetChunks: n, lamps };
  }

  return {
    show(next) {
      const start = performance.now();
      net = next;
      index.reset(next);
      sides.clear();
      const junctions = junctionCache(next);
      current = junctions;
      const built: number[] = [];
      for (let c = 0; c < chunks.length; c++) {
        build(c, junctions);
        clearStreet(c);
        // Built again over the next frames while the underground view is on.
        clearKerbs(c);
        if (chunks[c]) built.push(c);
      }
      stats = { ...counts(), ...streetCounts(), lastRebuilt: built.length, totalRebuilt: 0, lastBuildMs: performance.now() - start };
      return built;
    },
    apply(nodeIds, segIds) {
      if (!net) return [];
      const start = performance.now();
      const dirty = [...index.apply(net, nodeIds, segIds)].sort((a, b) => a - b);
      // A segment's sidewalks change with it, or with a junction at its ends, whose chunks are among those rebuilt.
      for (const seg of segIds) sides.delete(seg);
      for (const c of dirty) for (const seg of index.chunkSegs[c] ?? []) sides.delete(seg);
      const junctions = junctionCache(net);
      current = junctions;
      for (const c of dirty) {
        build(c, junctions);
        // Built again at once where it stands, so an edit near the camera never leaves a gap for a frame.
        if (street[c]) buildStreet(c);
        if (underground) buildKerbs(c, junctions);
        else clearKerbs(c);
      }
      stats = {
        ...counts(),
        ...streetCounts(),
        lastRebuilt: dirty.length,
        totalRebuilt: stats.totalRebuilt + dirty.length,
        lastBuildMs: performance.now() - start,
      };
      return dirty;
    },
    setBand(next, nextHeight) {
      band = next;
      height = nextHeight;
      showLayers();
    },
    setUnderground(on) {
      if (on === underground) return;
      underground = on;
      // Over the terrain while the view is on; hidden by it again once off.
      // Writing no depth either, so nothing drawn after them shows through a hill where they lie behind it.
      for (const m of Object.values(belowMaterials)) {
        m.depthTest = !on;
        m.depthWrite = !on;
        m.needsUpdate = true;
      }
      // The kerbs are built over the frames after the view opens (`update`), and freed when it closes: most players never open it.
      if (!on) for (let c = 0; c < kerbs.length; c++) clearKerbs(c);
      showLayers();
    },
    update(x, z, budgetMs, pixel) {
      eye = { x, z };
      if (pixel !== undefined && pixel > 0) showSpanning(pixel);
      const keep = ROADS.sidewalks.keepWithin * ROADS.sidewalks.keepWithin;
      for (let c = 0; c < street.length; c++) if (street[c] && reach(c) > keep) clearStreet(c);
      for (const s of street) if (s) showNear(s);
      const start = performance.now();
      for (const c of wanted()) {
        buildStreet(c);
        if (performance.now() - start >= budgetMs) break;
      }
      // The underground view's kerbs, in what time is left, but at least one chunk a frame.
      let first = true;
      for (const c of kerbsWanted()) {
        if (!first && performance.now() - start >= budgetMs) break;
        buildKerbs(c, current);
        first = false;
      }
    },
    pending: () => wanted().length + kerbsWanted().length,
    stats: () => ({ ...stats, ...streetCounts() }),
    kerbSides(chunk) {
      const runs: KerbRun[] = [];
      const decks: DeckLine[] = [];
      if (!net) return { runs, decks };
      // A road indexed only under the next chunk can still have a sidewalk in this one.
      const segs = new Set<number>();
      for (const c of neighbourhood(chunk)) for (const seg of index.chunkSegs[c] ?? []) segs.add(seg);
      for (const seg of [...segs].sort((a, b) => a - b)) {
        let side = sides.get(seg);
        if (!side) {
          side = { runs: kerbRuns(net, terrain, [seg], current), decks: deckLines(net, terrain, [seg], current) };
          sides.set(seg, side);
        }
        runs.push(...side.runs);
        decks.push(...side.decks);
      }
      return { runs, decks };
    },
    junctionMarks() {
      const marks: JunctionMarks = { gores: 0, paintedGores: 0, islands: 0, yieldEnds: 0 };
      if (!net) return marks;
      const segs: number[] = [];
      for (let s = 0; s < net.segFlags.length; s++) if (liveRoadSegment(net, s)) segs.push(s);
      marks.islands = ringIslandsAmong(net, segs).length;
      for (let node = 0; node < net.nodeX.length; node++) {
        if (!liveNode(net, node)) continue;
        if (entersRing(net, node)) marks.yieldEnds++;
        const j = junctionAt(net, node);
        for (const g of j?.gores ?? []) {
          marks.gores++;
          if (j && goreOutline(net, j, g)) marks.paintedGores++;
        }
      }
      return marks;
    },
    islandTrees(chunk) {
      if (!net) return null;
      const near = new Set<number>();
      for (const c of neighbourhood(chunk)) for (const s of index.chunkSegs[c] ?? []) near.add(s);
      let trees: DecorInstances | null = null;
      for (const island of ringIslandsAmong(net, near)) {
        if (chunkAt(island.x, island.z) !== chunk) continue;
        const t = islandTrees(terrain.seed, terrain, island);
        trees = trees ? joinInstances(trees, t) : t;
      }
      return trees;
    },
    decorMask(chunk) {
      if (!net) return null;
      const near = new Set<number>();
      const rings: number[][] = [];
      for (const c of neighbourhood(chunk)) {
        for (const s of index.chunkSegs[c] ?? []) near.add(s);
        for (const node of index.chunkNodes[c] ?? []) {
          const j = current(node);
          if (j && j.ring.length >= 6) rings.push(j.ring);
          for (const g of j?.gores ?? []) rings.push(g.kerb.length > 0 ? [...g.points, ...reversedPairs(g.kerb)] : g.points);
          if (j?.bend) rings.push(j.bend.ring);
        }
      }
      // Nothing wild grows on a ring's island: its own trees are planted (`islandTrees`).
      for (const island of ringIslandsAmong(net, near)) rings.push(island.edge);
      return near.size === 0 ? null : roadMask(net, chunk, near, rings);
    },
    setTraffic(colours, segments) {
      const rows = Math.max(1, Math.ceil((segments * 2) / TEXTURE_WIDTH));
      if (rows > traffic.texture.image.height) {
        const old = traffic.texture;
        // Room to grow, so a growing city does not make a texture a road.
        traffic.texture = trafficTexture(rows * 2);
        traffic.texel.value = traffic.texture;
        old.dispose();
      }
      const data = traffic.texture.image.data as Float32Array;
      data.set(colours.subarray(0, segments * 8));
      // Ids past the end, freed since, read clear.
      if (trafficSegments > segments) data.fill(0, segments * 8, trafficSegments * 8);
      trafficSegments = segments;
      traffic.texture.needsUpdate = true;
    },
    setTrafficOverlay(on) {
      trafficOverlay = on;
      showLayers();
    },
    setWakes(on) {
      wakesOn = on;
      showLayers();
    },
    setLaneMarks(on) {
      laneMarksOn = on;
      showLayers();
    },
    trafficShown: () => traffic.on.value === 1,
    trafficTexel(seg, dir = 0) {
      const data = traffic.texture.image.data as Float32Array;
      const at = (seg * 2 + dir) * 4;
      if (seg < 0 || at + 4 > data.length) return null;
      return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0, data[at + 3] ?? 0];
    },

    dispose() {
      stands.dispose();
      traffic.texture.dispose();
      for (let c = 0; c < chunks.length; c++) {
        clear(c);
        clearStreet(c);
        clearKerbs(c);
      }
      for (const r of [...Object.values(roots), ...Object.values(below), outlines]) r.removeFromParent();
      for (const m of [...Object.values(materials), ...Object.values(belowMaterials)]) m.dispose();
      kerbMaterial.dispose();
      portalMaterial.dispose();
      coverMaterial?.dispose();
      propMaterial.dispose();
      for (const g of Object.values(propGeometries)) g.dispose();
      wakeParts?.geometry.dispose();
      wakeParts?.material.dispose();
    },
  };
}

/** x and z pairs in the opposite order. */
function reversedPairs(xz: readonly number[]): number[] {
  const out: number[] = [];
  for (let k = xz.length - 2; k >= 0; k -= 2) out.push(xz[k] ?? 0, xz[k + 1] ?? 0);
  return out;
}
