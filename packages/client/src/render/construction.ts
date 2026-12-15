// Construction on screen (issue 136): a new building draws in three stages
// over `CONSTRUCTION.ticks` of game time. Scaffolding rises round its lot,
// the building rises inside it, and the scaffolding comes down. It is a view
// of a building the sim built whole on one tick: the sim has no construction
// state, and nothing here reaches it.
//
// A building's age is the game tick on screen less its `builtAt`, so the
// animation runs on game time: faster at 4x, frozen when paused, and done for
// a building already older than the animation when the city loads or when it
// comes into view. The shaders work the stages out per vertex from the
// building's `builtAt` and one uniform, the tick, so an animating building
// costs no draw call and no write a frame (building-meshes.ts).

import { attribute, clamp, cos, float, floor, fract, max, min, mix, positionGeometry, positionLocal, select, sin, step, uniform, varying, vec3, vec4 } from "three/tsl";
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Vector3, type Node, type UniformNode } from "three/webgpu";
import { TICK_MS } from "@city-council/sim";
import { CONSTRUCTION, MATERIALS } from "./config";
import { litMaterial, setFinish, type LitMaterial } from "./materials";

/** A `builtAt` that is always finished: for a building drawn before the animation, or with it off. */
export const LONG_AGO = -1e9;

/** How far through each stage a building `age` ticks old is, each from 0 to 1. */
export interface Stages {
  /** Share of the scaffolding's height standing: up over the first stage, down over the last. */
  scaffold: number;
  /** Share of the building's height risen out of the ground. */
  rise: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The stages of a building `age` ticks old. The shaders below work out the same. */
export function stagesAt(age: number): Stages {
  const u = age / CONSTRUCTION.ticks;
  const up = clamp01(u / CONSTRUCTION.scaffoldUp);
  const down = clamp01((u - (1 - CONSTRUCTION.scaffoldDown)) / CONSTRUCTION.scaffoldDown);
  const rise = clamp01((u - CONSTRUCTION.scaffoldUp) / (1 - CONSTRUCTION.scaffoldUp - CONSTRUCTION.scaffoldDown));
  return { scaffold: u >= 1 ? 0 : up * (1 - down), rise };
}

/** Whether a building built at `builtAt` is still under construction at tick `tick`. */
export function underConstruction(builtAt: number, tick: number): boolean {
  return tick - builtAt < CONSTRUCTION.ticks;
}

/** The tick a building's construction ends on. */
export function finishedAt(builtAt: number): number {
  return builtAt + CONSTRUCTION.ticks;
}

type F = Node<"float">;

/** The tick on screen, read by every construction shader. Set once a frame. */
export function tickUniform(): UniformNode<"float", number> {
  // Far in the future until the first frame sets it, so nothing animates before the city is known.
  return uniform(1e9);
}

/** `stagesAt(tick - built).rise`, in a shader. */
export function riseNode(tick: F, built: F) {
  const u = float(tick).sub(built).div(CONSTRUCTION.ticks);
  return clamp(u.sub(CONSTRUCTION.scaffoldUp).div(1 - CONSTRUCTION.scaffoldUp - CONSTRUCTION.scaffoldDown), 0, 1);
}

/** `stagesAt(tick - built).scaffold`, in a shader. */
export function scaffoldNode(tick: F, built: F) {
  const u = float(tick).sub(built).div(CONSTRUCTION.ticks);
  const up = clamp(u.div(CONSTRUCTION.scaffoldUp), 0, 1);
  const down = clamp(u.sub(1 - CONSTRUCTION.scaffoldDown).div(CONSTRUCTION.scaffoldDown), 0, 1);
  return select(u.greaterThanEqual(1), 0, up.mul(float(1).sub(down)));
}

/**
 * A rising building, in a shader. `built` is when it was built, `height` its
 * height in metres above the ground it stands on, and `y` each vertex's
 * height above the bottom of its foundations. The building is drawn `sink`
 * metres lower than it stands, a little more than its height at first, so
 * it comes up out of the ground as it rises. Whatever has sunk below where
 * the bottom of its foundations stands is not drawn: `keep` is false there.
 * The foundations reach down past the lowest ground under the lot (theme
 * generators), so on a slope the building comes up out of the ground on
 * every side, with the terrain hiding what is still under it. A finished
 * building sinks by nothing and keeps every pixel.
 */
export function rising(tick: F, built: F, height: F, y: F) {
  const r = riseNode(tick, built);
  // 20 cm more than the height, so a flat roof is under the ground before the building starts to rise.
  const sink = varying(float(1).sub(r).mul(float(height).add(0.2)));
  const below = varying(float(y));
  const done = varying(r).greaterThanEqual(0.999);
  return { sink, keep: done.or(below.greaterThanEqual(sink)) };
}

/** What each vertex of the site's geometry (`siteGeometry`) belongs to, in its `sitePart` attribute. */
export const SITE_PART = { scaffold: 0, fence: 1, crane: 2 } as const;

/**
 * A building site round one building (M5.5-14), as one instance, scaled by
 * the instance's matrix to the scaffolding's box (`scaffoldSize`):
 *
 * - the scaffolding, the four walls of a unit box, drawn as a lattice by its
 *   material: poles and boards, and nothing between them. Each wall says
 *   which way it runs in `scaffoldAxis`.
 * - the hoarding, four walls `CONSTRUCTION.fence.out` metres outside the
 *   scaffolding and `fence.height` metres tall. Across, in shares of the
 *   box from -0.5 to 0.5; up, in metres.
 * - a tower crane beside the box, for a building `crane.from` metres tall
 *   or more: a mast standing `crane.over` metres over the scaffolding, its
 *   jib over the building and its counter-jib behind. In metres from the
 *   foot of the mast; `siteTop` 1 lifts a vertex to the top of the mast.
 *
 * The material (`scaffoldMaterial`) places the hoarding and the crane in
 * metres, whatever the box's size.
 */
export function siteGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const axes: number[] = [];
  const parts: number[] = [];
  const tops: number[] = [];
  const indices: number[] = [];
  /** One quad, its corners counter-clockwise from outside, each with its lift to the mast's top. */
  const quad = (part: number, n: [number, number, number], along: number, corners: [number, number, number][], top: number[] = [0, 0, 0, 0]) => {
    const at = positions.length / 3;
    corners.forEach((c, k) => {
      positions.push(...c);
      normals.push(...n);
      axes.push(along);
      parts.push(part);
      tops.push(top[k] ?? 0);
    });
    indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  /** Four walls of a box x, z in [-0.5, 0.5], y from 0 to `h`: +x, -x, +z, -z. */
  const walls = (part: number, h: number) => {
    quad(part, [1, 0, 0], 1, [[0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, h, -0.5], [0.5, h, 0.5]]);
    quad(part, [-1, 0, 0], 1, [[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, h, 0.5], [-0.5, h, -0.5]]);
    quad(part, [0, 0, 1], 0, [[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, h, 0.5], [-0.5, h, 0.5]]);
    quad(part, [0, 0, -1], 0, [[0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, h, -0.5], [0.5, h, -0.5]]);
  };
  /** A box in metres, x0..x1, y0..y1, z0..z1, its bottom lifted by `t0` and its top by `t1` to the mast's top. */
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, t0: number, t1: number, lattice = false) => {
    const C = SITE_PART.crane;
    const b = [t0, t0, t1, t1];
    // A lattice's walls say which way they face, 2 across x and 3 across z, for the material to draw its struts.
    const ax = lattice ? 2 : 1;
    const az = lattice ? 3 : 0;
    quad(C, [1, 0, 0], ax, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], b);
    quad(C, [-1, 0, 0], ax, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], b);
    quad(C, [0, 0, 1], az, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], b);
    quad(C, [0, 0, -1], az, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], b);
    quad(C, [0, 1, 0], 0, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [t1, t1, t1, t1]);
  };
  walls(SITE_PART.scaffold, 1);
  walls(SITE_PART.fence, CONSTRUCTION.fence.height);
  // The crane: its mast from the ground to the top, then the jib out over the building (-x), the counter-jib, its weight and the cab, all lifted to the top.
  const K = CONSTRUCTION.crane;
  const m = K.mast / 2;
  box(-m, m, 0, 0, -m, m, 0, 1, true);
  box(-K.jib, K.counter, 0, K.boom, -m * 0.7, m * 0.7, 1, 1);
  box(K.counter - 4, K.counter, -2.2, 0, -m * 0.9, m * 0.9, 1, 1);
  box(-m - 2.4, -m, -2.4, 0, m, m + 2, 1, 1);
  box(-m * 0.4, m * 0.4, K.boom, K.boom + 5, -m * 0.4, m * 0.4, 1, 1);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  g.setAttribute("scaffoldAxis", new BufferAttribute(new Float32Array(axes), 1));
  g.setAttribute("sitePart", new BufferAttribute(new Float32Array(parts), 1));
  g.setAttribute("siteTop", new BufferAttribute(new Float32Array(tops), 1));
  g.setIndex(new BufferAttribute(new Uint16Array(indices), 1));
  return g;
}

function linear(hex: number) {
  const c = new Color(hex);
  return uniform(new Vector3(c.r, c.g, c.b));
}

/** 1 within `half` metres of a line every `size / n` metres along a span of `size` metres, `t` in [0, 1] across it, including both ends. */
function lines(t: F, size: F, spacing: number, half: number) {
  const n = max(floor(float(size).div(spacing).add(0.5)), 1);
  const f = fract(float(t).mul(n));
  return step(min(f, float(1).sub(f)).mul(float(size).div(n)), half);
}

/**
 * The building site's material (`siteGeometry`). Each instance carries its
 * scaffolding's box size in metres and its turn, `scaffoldSize`, its building's
 * `builtAt`, its lot's ground over the box's bottom and its chunk's fade, `scaffoldBuilt`. The
 * scaffolding is drawn where a pole or a board is, up to the share of the
 * height the stage has standing; the hoarding and the crane stand the whole time the building is under construction, the crane
 * only round a building `CONSTRUCTION.crane.from` metres tall or more.
 * `kept` is the buildings' dither for a chunk changing form
 * (building-meshes.ts).
 */
export function scaffoldMaterial(tick: F, kept: (fade: Node<"float">) => Node<"float">): LitMaterial {
  const m = litMaterial();
  setFinish(m, MATERIALS.scaffolding);
  m.name = "scaffolding";
  m.side = DoubleSide;
  const sized = attribute<"vec4">("scaffoldSize", "vec4");
  // The box's size in metres, and its turn about y, which the instance's matrix holds too.
  const size = sized.xyz;
  const builtAt = attribute<"vec3">("scaffoldBuilt", "vec3");
  // When the building was built, and how far its lot's ground stands over the bottom of the box.
  const built = builtAt.x;
  const ground = builtAt.y;
  // Its chunk's fade rides with them, so the mesh keeps to seven attributes (building-meshes.ts, `meshFor`).
  const fade = varying(builtAt.z);
  const axis = attribute<"float">("scaffoldAxis", "float");
  const part = attribute<"float">("sitePart", "float");
  const top = attribute<"float">("siteTop", "float");
  const F = CONSTRUCTION.fence;
  const K = CONSTRUCTION.crane;
  // In metres from the box's bottom centre, before its turn. The hoarding: across, the box and `fence.out` metres either
  // side; up, from the box's bottom, under the ground on a slope, to `fence.height` over the lot's ground. The crane: its
  // mast `crane.aside` metres in from the box's +x wall near its -z corner, from the box's bottom to `crane.over` metres
  // over its top, where `siteTop` lifts the rest. Built in metres, so a box of no size (the warm-up's) divides by nothing.
  const p = positionGeometry;
  const metres = p.mul(size);
  const fence = vec3(p.x.mul(float(size.x).add(2 * F.out)), select(p.y.greaterThan(0.01), p.y.add(ground), float(0)), p.z.mul(float(size.z).add(2 * F.out)));
  const crane = vec3(float(size.x).mul(0.5).sub(K.aside).add(p.x), p.y.add(top.mul(float(size.y).add(K.over))), float(size.z).mul(-0.5).add(K.aside).add(p.z));
  const shaped = select(part.lessThan(0.5), metres, select(part.lessThan(1.5), fence, crane));
  // three.js has placed the vertex by the instance's matrix already: move it by the change of shape, turned as that matrix does.
  const moved = shaped.sub(metres);
  const c = cos(sized.w);
  const s = sin(sized.w);
  m.positionNode = positionLocal.add(vec3(moved.x.mul(c).add(moved.z.mul(s)), moved.y, moved.z.mul(c).sub(moved.x.mul(s)))) as unknown as Node<"vec3">;
  // Few varyings, for WebGPU's limit on them: the part and the wall's way in one, the crane's lattice coordinates in it too.
  const u = float(tick).sub(built).div(CONSTRUCTION.ticks);
  const underway = select(u.greaterThanEqual(0).and(u.lessThan(1)), float(1), float(0));
  const tallNow = select(float(size.y).sub(ground).greaterThanEqual(K.from + CONSTRUCTION.over), float(1), float(0));
  const info = varying(vec4(part, axis, select(axis.lessThan(2.5), p.z, p.x), p.y.add(top.mul(float(size.y).add(K.over)))));
  const flags = varying(vec3(scaffoldNode(tick, built), underway, tallNow));
  const isPart = (k: number) => float(info.x).sub(k).abs().lessThan(0.5);
  const standing = flags.x;
  const height = varying(size.y);
  const up = varying(positionGeometry.y.mul(size.y));
  // Across the wall from one corner to the other, 0 to 1, and the wall's length.
  const t = varying(select(axis.lessThan(0.5), positionGeometry.x, positionGeometry.z).add(0.5));
  const span = varying(select(axis.lessThan(0.5), size.x, size.z));
  const pole = lines(t, span, CONSTRUCTION.poleSpacing, CONSTRUCTION.pole / 2);
  const board = lines(float(up).div(height), height, CONSTRUCTION.lift, CONSTRUCTION.board / 2);
  const scaffold = mix(linear(CONSTRUCTION.boardColour), linear(CONSTRUCTION.poleColour), pole);
  m.colorNode = select(isPart(SITE_PART.scaffold), scaffold, select(isPart(SITE_PART.fence), linear(F.colour), linear(K.colour)));
  const lattice = max(pole, board).greaterThan(0.5);
  // The scaffolding stands from the ground up to its share: rising, it grows from the bottom, and coming down, it goes from the top.
  const scaffolding = isPart(SITE_PART.scaffold).and(lattice).and(float(up).lessThanEqual(float(standing).mul(height))).and(standing.greaterThan(0));
  // The mast is a lattice: its four corner posts, rungs every `crane.mast` metres up and a diagonal between them.
  const mastFace = float(info.y).greaterThan(1.5);
  const across = float(info.z);
  const craneUp = float(info.w);
  const rung = fract(craneUp.div(K.mast));
  const strut = min(rung, float(1).sub(rung)).lessThan(0.07);
  const post = across.abs().greaterThan(K.mast / 2 - 0.16);
  const diagonal = fract(craneUp.add(across).div(K.mast).mul(0.5)).sub(0.5).abs().greaterThan(0.43);
  const strutted = mastFace.not().or(post).or(strut).or(diagonal);
  const tall = float(flags.z).greaterThan(0.5);
  const site = float(flags.y).greaterThan(0.5).and(isPart(SITE_PART.scaffold).not()).and(isPart(SITE_PART.crane).not().or(tall.and(strutted)));
  const stands = scaffolding.or(site);
  m.maskNode = stands.and(kept(fade).greaterThan(0.5));
  // Its shadow is whole while its chunk changes form, as the buildings' are (building-meshes.ts, `buildingMaterial`).
  m.maskShadowNode = stands;
  return m;
}

/**
 * The tick on screen, from the mirror's: the mirror moves in whole ticks
 * when deltas arrive, and between them the clock runs on at the city's
 * speed, by at most `lead` ticks, so a building rises smoothly at 1x. It
 * never runs back, except to a snapshot, which may be of another city.
 * Paused, it stops. Real time is read here only to smooth what is drawn;
 * nothing the sim does depends on it.
 */
export interface GameClock {
  /** The mirror is at `tick` and runs at `speed`, as of real time `nowMs`. */
  observe(tick: number, speed: number, nowMs: number): void;
  /** A snapshot: the clock starts again at its tick. */
  reset(tick: number, speed: number, nowMs: number): void;
  /** The tick to draw at real time `nowMs`. */
  at(nowMs: number): number;
}

export function createGameClock(lead = 1): GameClock {
  let tick = 0;
  let speed = 0;
  let since = 0;
  let shown = -Infinity;
  return {
    observe(t, s, nowMs) {
      if (t !== tick || s !== speed) {
        tick = t;
        speed = s;
        since = nowMs;
      }
    },
    reset(t, s, nowMs) {
      tick = t;
      speed = s;
      since = nowMs;
      shown = -Infinity;
    },
    at(nowMs) {
      const ahead = Math.min(lead, (Math.max(0, nowMs - since) * speed) / TICK_MS);
      shown = Math.max(shown, tick + ahead);
      return shown;
    },
  };
}
