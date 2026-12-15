// Decoration on screen: trees and grass tufts as instanced meshes, one set
// per terrain chunk, built the first time a chunk comes near the camera and
// hidden again when it is far. Placement comes from decor.ts. At Low the
// trees are low-poly; at Balanced and High they are the tree model with a
// canopy (trees.ts, M5.5-08), each chunk drawn at one of its levels of
// detail, and the grass takes the meadow's greens. A switch builds every
// chunk again, keeping the old decoration on screen until then.
// Nothing stands where a road is: the road layer gives each chunk a mask,
// and a chunk whose mask changes is built again. Its old decoration stays
// on screen until the new one replaces it in the same update, so a
// building arriving on a lot does not blink the chunk's trees (issue 141).
// At Balanced and High the buildings' layer also names spots in each
// house's yard, and the chunk plants one to three of them with the canopy
// trees (M5.5-09), chosen by the seed and the building's id. The street
// trees along the sidewalks join them the same way (M5.5-10): the street
// props' layer places them (street-props.ts) and this one draws them, in
// meshes of their own shown in the street band only, as the other street
// props are. From higher up their crowns would hide the roads and the
// overlays drawn on them.

import { attribute, vec4 } from "three/tsl";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Object3D,
  Vector3,
} from "three/webgpu";
import { stillGroup } from "./still";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CHUNK_SIZE, type Terrain } from "@city-council/sim";
import type { ZoomBand } from "../camera/zoom-band";
import { CANOPY_TREES, DECOR, GROUND_COVER, MATERIALS, STREET_PROPS } from "./config";
import { DECOR_STRIDE, cellHash, joinInstances, placeDecor, withoutDropped, yardTrees, type DecorInstances } from "./decor";
import { TREE_LEVELS, buildTreeModel, createLeafAtlas, createTreeMaterial, speciesTints, tileMetres, type TreeModel, type TreeSpecies } from "./trees";
import type { LitMaterial } from "./materials";
import { MASK_GRASS, MASK_TREES, masked } from "./road-geometry";
import { chunkCentre, chunksPerSide } from "./terrain-chunks";
import { lookSlice } from "./look-slice";
import { litMaterial, setFinish } from "./materials";
import { natural } from "./look-slice-materials";

/**
 * Milliseconds of each frame spent building chunks that came into range, so
 * moving the camera does not stutter. At least one chunk is built per frame.
 */
const BUILD_MS_PER_FRAME = 6;

const TRUNK = 0x6b4f36;
/** Tints an instance's leaves pick between, by its shade. */
const LEAVES = { broadleaf: [0x4f7d3a, 0x76994a], conifer: [0x2f5634, 0x4a6e3d], grass: [0x6f9a45, 0x9bb860] } as const;

/** Paints every vertex of `g` one colour, as a `color` attribute. */
function paint(g: BufferGeometry, hex: number): BufferGeometry {
  const c = new Color(hex);
  const n = g.getAttribute("position").count;
  const colors = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    colors[v * 3] = c.r;
    colors[v * 3 + 1] = c.g;
    colors[v * 3 + 2] = c.b;
  }
  g.setAttribute("color", new BufferAttribute(colors, 3));
  return g;
}

/** Merges parts into one non-indexed geometry with position, normal and color. */
function merge(parts: BufferGeometry[]): BufferGeometry {
  const flat = parts.map((p) => {
    const f = p.index ? p.toNonIndexed() : p;
    f.deleteAttribute("uv");
    return f;
  });
  const merged = mergeGeometries(flat);
  if (!merged) throw new Error("decor geometry parts do not match");
  for (const p of [...parts, ...flat]) p.dispose();
  return merged;
}

// Unit models, 1 m tall with the base at the origin. Instances scale them to
// their height. Open-ended trunks and cones: their caps sit inside the crown
// or under the ground, so they would only cost triangles. Trunks are white times the trunk colour, leaves white, so
// the instance colour tints only the leaves.

function broadleafGeometry(): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.035, 0.05, 0.4, 5, 1, true).translate(0, 0.2, 0), TRUNK);
  const crown = paint(new IcosahedronGeometry(0.3, 0).scale(1, 1.05, 1).translate(0, 0.66, 0), 0xffffff);
  return merge([trunk, crown]);
}

function coniferGeometry(): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.03, 0.045, 0.25, 5, 1, true).translate(0, 0.125, 0), TRUNK);
  const lower = paint(new ConeGeometry(0.24, 0.55, 7, 1, true).translate(0, 0.42, 0), 0xffffff);
  const upper = paint(new ConeGeometry(0.16, 0.4, 7, 1, true).translate(0, 0.78, 0), 0xffffff);
  return merge([trunk, lower, upper]);
}

/**
 * A tuft: three thin blades fanned around the base, each wound both ways
 * with an upward normal, so it lights the same from any side. (A
 * double-sided material would flip the normal on back faces and draw them
 * dark.)
 */
function grassGeometry(): BufferGeometry {
  const blades = 3;
  const positions: number[] = [];
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI;
    const dx = Math.cos(a) * 0.12;
    const dz = Math.sin(a) * 0.12;
    const lean = (b - 1) * 0.18;
    const tip = [Math.sin(a) * lean, 1, -Math.cos(a) * lean];
    const left = [-dx, 0, -dz];
    const right = [dx, 0, dz];
    positions.push(...left, ...right, ...tip, ...right, ...left, ...tip);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  const n = positions.length / 3;
  const normals = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    normals[v * 3 + 1] = 1;
    // Darker at the root, so a tuft reads against the ground.
    const y = positions[v * 3 + 1] ?? 0;
    const k = 0.55 + 0.45 * y;
    colors[v * 3] = k;
    colors[v * 3 + 1] = k;
    colors[v * 3 + 2] = k;
  }
  g.setAttribute("normal", new BufferAttribute(normals, 3));
  g.setAttribute("color", new BufferAttribute(colors, 3));
  return g;
}

/** How the decoration is drawn: the trees with canopies or the low-poly ones, and the grass in the meadow's greens or Low's. */
export interface DecorLook {
  /** `canopyTrees` in VISUAL_FEATURES. */
  canopy: boolean;
  /** `groundCover` in VISUAL_FEATURES: the grass takes the meadow's greens. */
  cover: boolean;
  /** `yardTrees` in VISUAL_FEATURES: trees in house yards, drawn with the canopy trees. */
  yard: boolean;
  /** `streetTrees` in VISUAL_FEATURES: trees along the sidewalks, drawn with the canopy trees. */
  street: boolean;
  /** `denseProps`: the street trees stand closer. */
  dense: boolean;
}

/** Low's look: low-poly trees, Low's greens, no yard or street trees. */
export const LOW_LOOK: DecorLook = { canopy: false, cover: false, yard: false, street: false, dense: false };

/** Decoration shown on the map, and its controls. */
export interface DecorLayer {
  /**
   * Shows or hides each chunk's decoration for the camera at `eye`,
   * building any newly in range for about `budgetMs` (at least one chunk).
   * `Infinity` builds every chunk in range now.
   */
  update(eye: Vector3, budgetMs?: number): void;
  /**
   * Chunks in range of the camera at the last update that are not built,
   * or are marked to build again since.
   */
  pending(): number;
  /** Instances drawn last update: trees and grass tufts. */
  counts(): { trees: number; grass: number };
  /**
   * Checks the road mask of each of `chunks` again, with its yard tree
   * spots, and marks any built decoration whose mask changed, so the next update builds it anew. A
   * chunk in range keeps drawing its old decoration until then; one out of
   * range is dropped now. Returns the chunks marked or dropped.
   */
  refresh(chunks: Iterable<number>): number[];
  /**
   * Makes what `look` draws with before a switch to it, so a precompile of
   * the scene finds its shaders: the tree models, the leaf atlas and the
   * material, with a hidden mesh of them in the scene. Draws nothing new.
   */
  prepare(look: DecorLook): void;
  /** Switches to `look`: each chunk is built again, its old decoration drawn until then. */
  setLook(look: DecorLook): void;
  /** The look drawn, or being built toward. */
  look(): DecorLook;
  /** The street trees show in the street band only. */
  setBand(band: ZoomBand): void;
  /** Shows or hides every tree and tuft of grass: the underground view hides them (M5-09). */
  setVisible(on: boolean): void;
  dispose(): void;
}

interface ChunkSlot {
  centre: Vector3;
  /** The trees: one group for the low-poly ones, or one per level of detail for those with canopies. */
  trees: Group[] | null;
  grass: Group | null;
  treeCount: number;
  /** The street trees among them, and their meshes, one per species and level of detail. */
  streetCount: number;
  street: InstancedMesh[];
  grassCount: number;
  /** The level of detail the canopy trees draw at, nearest 0; null until the chunk is first shown after a build. */
  level: number | null;
  /** Fingerprint of the road mask the decoration was built with, and of the yard and street trees where the look plants them. */
  maskKey: string;
  /** Whether the mask or the look changed since the decoration was built: it is drawn until it is built again. */
  stale: boolean;
}

/** A short fingerprint of a mask, to tell whether it changed. */
function maskKey(mask: Uint8Array | null): string {
  if (!mask) return "";
  let h = 0x811c9dc5;
  let set = 0;
  for (let k = 0; k < mask.length; k++) {
    const v = mask[k] ?? 0;
    if (v === 0) continue;
    set++;
    h = Math.imul(h ^ k, 0x01000193);
    h = Math.imul(h ^ v, 0x01000193);
  }
  return `${set}:${(h >>> 0).toString(16)}`;
}

/** A short fingerprint of a chunk's yard tree spots, or of its street trees, to tell whether they changed. */
function spotsKey(spots: Float32Array | null): string {
  if (!spots) return "";
  let h = 0x811c9dc5;
  for (let k = 0; k < spots.length; k++) h = Math.imul(h ^ Math.round((spots[k] ?? 0) * 16), 0x01000193);
  return `${spots.length}:${(h >>> 0).toString(16)}`;
}

// Salts for the dice of a canopy tree: its species and its tint, from its position, so the forest is the same for everyone.
const SALT_SPECIES = 0x51ed;
const SALT_TINT = 0x7a3c;
const SALT_STREET = 0x5e7b;

/** A die in [0, 1) for the tree standing at (x, z), from the seed. */
function treeDie(seed: number, x: number, z: number, salt: number): number {
  return cellHash(seed, Math.floor(x * 8), Math.floor(z * 8), salt) / 4294967296;
}

/** The species a broadleaf tree at (x, z) is, by `CANOPY_TREES.forestBroadleaf`'s weights. */
export function broadleafSpecies(seed: number, x: number, z: number): TreeSpecies {
  const weights = Object.entries(CANOPY_TREES.forestBroadleaf) as [TreeSpecies, number][];
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  let roll = treeDie(seed, x, z, SALT_SPECIES) * total;
  for (const [species, w] of weights) {
    roll -= w;
    if (roll < 0) return species;
  }
  return weights[weights.length - 1]?.[0] ?? "plane";
}

/** Ground distance from `eye` to the nearest point of the chunk centred on `centre`. */
function groundReach(eye: Vector3, centre: Vector3): number {
  const dx = Math.max(0, Math.abs(eye.x - centre.x) - CHUNK_SIZE / 2);
  const dz = Math.max(0, Math.abs(eye.z - centre.z) - CHUNK_SIZE / 2);
  return Math.hypot(dx, dz);
}

/** The species a street tree at (x, z) is, by `STREET_PROPS.trees.species`' weights. */
export function streetSpecies(seed: number, x: number, z: number): TreeSpecies {
  const weights = Object.entries(STREET_PROPS.trees.species) as [TreeSpecies, number][];
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  let roll = treeDie(seed, x, z, SALT_STREET) * total;
  for (const [species, w] of weights) {
    roll -= w;
    if (roll < 0) return species;
  }
  return weights[weights.length - 1]?.[0] ?? "locust";
}

/**
 * The level of detail a chunk `distance` metres from the camera draws its
 * canopy trees at, given the level it draws at now: a chunk moves to a
 * nearer level only once it is a little inside its line, and to a further
 * one a little outside it.
 */
export function canopyLevel(distance: number, now: number | null, levels: readonly number[] = CANOPY_TREES.levels, hysteresis: number = CANOPY_TREES.hysteresis): number {
  let level = 0;
  while (level < levels.length && distance >= (levels[level] ?? Infinity)) level++;
  if (now === null || level === now) return level;
  // Within the band round the line next to the level it has, the chunk keeps it: the line nearer the camera when it
  // would move nearer, the one further out when it would move out.
  const line = levels[level < now ? now - 1 : now] ?? 0;
  return Math.abs(distance - line) < line * hysteresis ? now : level;
}

/** What the canopy trees draw with, made once, at the first switch to them. */
interface Canopy {
  models: Map<TreeSpecies, TreeModel>;
  atlas: ReturnType<typeof createLeafAtlas>;
  material: LitMaterial;
  /** A hidden tree, so a precompile of the scene builds the material's shaders. */
  warm: InstancedMesh;
}

/** Builds the decoration layer for `terrain` under `parent`. Nothing is placed until `update`. */
export function createDecorLayer(
  terrain: Terrain,
  parent: Object3D,
  roadMask: (chunk: number) => Uint8Array | null = () => null,
  initial: DecorLook = LOW_LOOK,
  yardSpots: (chunk: number) => Float32Array | null = () => null,
  streetTrees: (chunk: number) => DecorInstances | null = () => null,
): DecorLayer {
  const geometries = {
    broadleaf: broadleafGeometry(),
    conifer: coniferGeometry(),
    grass: grassGeometry(),
  };
  const treeMaterial = litMaterial({ vertexColors: true });
  treeMaterial.name = "trees";
  setFinish(treeMaterial, MATERIALS.trees);
  const grassMaterial = litMaterial({ vertexColors: true });
  grassMaterial.name = "grass";
  setFinish(grassMaterial, MATERIALS.grass);
  if (lookSlice()) {
    // The vertical slice (M5.5-02): the greens muted as the ground's are.
    for (const m of [treeMaterial, grassMaterial]) {
      m.vertexColors = false;
      m.colorNode = vec4(natural(attribute<"vec3">("color", "vec3"), false), 1);
    }
  }

  const root = stillGroup();
  root.name = "decor";
  parent.add(root);

  let look: DecorLook = { ...initial };
  let canopy: Canopy | null = null;
  let band: ZoomBand = "city";

  function canopyParts(): Canopy {
    if (canopy) return canopy;
    const metres = tileMetres();
    const models = new Map<TreeSpecies, TreeModel>();
    // Every species the forest's and the streets' weights name, and the spruce for the conifers.
    const species = new Set<TreeSpecies>([
      ...(Object.keys(CANOPY_TREES.forestBroadleaf) as TreeSpecies[]),
      ...(Object.keys(STREET_PROPS.trees.species) as TreeSpecies[]),
      "spruce",
    ]);
    for (const s of species) models.set(s, buildTreeModel(s, metres));
    const atlas = createLeafAtlas();
    const material = createTreeMaterial(atlas);
    const any = models.get("spruce") as TreeModel;
    const warm = new InstancedMesh(any.levels[0], material, 1);
    warm.name = "canopy trees warm";
    warm.setColorAt(0, new Color(1, 1, 1));
    warm.castShadow = true;
    warm.receiveShadow = true;
    warm.visible = false;
    root.add(warm);
    canopy = { models, atlas, material, warm };
    return canopy;
  }
  if (look.canopy) canopyParts();

  const per = chunksPerSide(terrain);
  const slots: ChunkSlot[] = [];
  for (let cj = 0; cj < per; cj++) {
    for (let ci = 0; ci < per; ci++) {
      const c = chunkCentre(ci, cj);
      slots.push({
        centre: new Vector3(c.x, terrain.waterLevel, c.z),
        trees: null,
        grass: null,
        treeCount: 0,
        streetCount: 0,
        street: [],
        grassCount: 0,
        level: null,
        maskKey: "",
        stale: false,
      });
    }
  }

  const dummy = new Object3D();
  const tint = new Color();
  const tintA = new Color();
  const tintB = new Color();

  function instanced(kind: keyof typeof geometries, placed: DecorInstances, widthScale: number): InstancedMesh | null {
    if (placed.count === 0) return null;
    const mesh = new InstancedMesh(geometries[kind], kind === "grass" ? grassMaterial : treeMaterial, placed.count);
    mesh.name = kind;
    // Trees cast and take shadows, the first instanced meshes to do both.
    // Grass only takes them: a tuft's shadow is under a pixel.
    mesh.castShadow = kind !== "grass";
    mesh.receiveShadow = true;
    const [a, b] = kind === "grass" && look.cover ? GROUND_COVER.grassTints : LEAVES[kind];
    tintA.set(a);
    tintB.set(b);
    const d = placed.data;
    for (let k = 0; k < placed.count; k++) {
      const o = k * DECOR_STRIDE;
      const h = d[o + 3] ?? 1;
      dummy.position.set(d[o] ?? 0, d[o + 1] ?? 0, d[o + 2] ?? 0);
      dummy.rotation.set(0, d[o + 4] ?? 0, 0);
      dummy.scale.set(h * widthScale, h, h * widthScale);
      dummy.updateMatrix();
      mesh.setMatrixAt(k, dummy.matrix);
      mesh.setColorAt(k, tint.lerpColors(tintA, tintB, d[o + 5] ?? 0));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  /**
   * The canopy trees of one chunk: for each species, one mesh per level of
   * detail, sharing one set of instance matrices and tints, so a change of
   * level only shows another mesh. Returns a group per level. The broadleaf
   * trees from `streetFrom` on are street trees, of the streets' species.
   */
  function canopyTrees(broadleaf: DecorInstances, conifer: DecorInstances, streetFrom = broadleaf.count): { levels: Group[]; street: InstancedMesh[] } {
    const parts = canopyParts();
    const bySpecies = new Map<TreeSpecies, number[]>();
    const streetBySpecies = new Map<TreeSpecies, number[]>();
    const add = (into: Map<TreeSpecies, number[]>, species: TreeSpecies, offset: number) => {
      const list = into.get(species) ?? [];
      list.push(offset);
      into.set(species, list);
    };
    for (let k = 0; k < broadleaf.count; k++) {
      const o = k * DECOR_STRIDE;
      const x = broadleaf.data[o] ?? 0;
      const z = broadleaf.data[o + 2] ?? 0;
      if (k < streetFrom) add(bySpecies, broadleafSpecies(terrain.seed, x, z), o);
      else add(streetBySpecies, streetSpecies(terrain.seed, x, z), o);
    }
    const street: InstancedMesh[] = [];
    const levels = Array.from({ length: TREE_LEVELS }, (_, l) => {
      const g = stillGroup();
      g.name = `canopy trees ${l}`;
      g.visible = false;
      return g;
    });
    const build = (species: TreeSpecies, data: Float32Array, offsets: readonly number[], along = false) => {
      if (offsets.length === 0) return;
      const model = parts.models.get(species) as TreeModel;
      const tints = speciesTints(species);
      const meshes = model.levels.map((geometry) => new InstancedMesh(geometry, parts.material, offsets.length));
      const first = meshes[0] as InstancedMesh;
      offsets.forEach((o, k) => {
        const x = data[o] ?? 0;
        const z = data[o + 2] ?? 0;
        const s = (data[o + 3] ?? 1) / model.height;
        dummy.position.set(x, data[o + 1] ?? 0, z);
        dummy.rotation.set(0, data[o + 4] ?? 0, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        first.setMatrixAt(k, dummy.matrix);
        const shade = data[o + 5] ?? 0;
        const pick = Math.min(tints.length - 1, Math.floor(treeDie(terrain.seed, x, z, SALT_TINT) * tints.length));
        tint.set(tints[pick] ?? 0x4b6a29).multiplyScalar(1 + CANOPY_TREES.tintSpread * (2 * shade - 1));
        first.setColorAt(k, tint);
      });
      first.instanceMatrix.needsUpdate = true;
      if (first.instanceColor) first.instanceColor.needsUpdate = true;
      meshes.forEach((mesh, l) => {
        if (l > 0) {
          mesh.instanceMatrix = first.instanceMatrix;
          mesh.instanceColor = first.instanceColor;
        }
        mesh.name = `${along ? "street " : ""}${species} ${l}`;
        if (along) {
          // The update shows them where the camera is near enough.
          mesh.visible = false;
          street.push(mesh);
        }
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        mesh.matrixAutoUpdate = false;
        levels[l]?.add(mesh);
      });
    };
    for (const [species, offsets] of bySpecies) build(species, broadleaf.data, offsets);
    for (const [species, offsets] of streetBySpecies) build(species, broadleaf.data, offsets, true);
    build("spruce", conifer.data, Array.from({ length: conifer.count }, (_, k) => k * DECOR_STRIDE));
    return { levels, street };
  }

  /** The fingerprint a chunk's decoration is built for: its mask's, and its yard and street trees' where the look plants them. */
  function keyOf(index: number, mask: Uint8Array | null): string {
    let key = maskKey(mask);
    if (look.canopy && look.yard) key += `|${spotsKey(yardSpots(index))}`;
    if (look.canopy && look.street) key += `|${spotsKey(streetTrees(index)?.data ?? null)}`;
    return key;
  }

  function build(slot: ChunkSlot, index: number): void {
    const placed = placeDecor(terrain, index % per, Math.floor(index / per));
    const mask = roadMask(index);
    const off = (bit: number) => (x: number, z: number) => masked(mask, index, x, z, bit);
    const decor = {
      broadleaf: withoutDropped(placed.broadleaf, off(MASK_TREES)),
      conifer: withoutDropped(placed.conifer, off(MASK_TREES)),
      grass: withoutDropped(placed.grass, off(MASK_GRASS)),
    };
    slot.maskKey = keyOf(index, mask);
    slot.stale = false;
    let trees: Group[];
    slot.street = [];
    slot.streetCount = 0;
    if (look.canopy) {
      // The yard trees stand on the lots the mask keeps the rest off.
      if (look.yard) {
        const yard = yardTrees(terrain.seed, yardSpots(index));
        decor.broadleaf = joinInstances(decor.broadleaf, yard.broadleaf);
        decor.conifer = joinInstances(decor.conifer, yard.conifer);
      }
      // The street trees stand on the sidewalks, which the mask keeps the rest off.
      const forest = decor.broadleaf.count;
      const street = look.street ? streetTrees(index) : null;
      if (street) decor.broadleaf = joinInstances(decor.broadleaf, street);
      const canopyBuilt = canopyTrees(decor.broadleaf, decor.conifer, forest);
      trees = canopyBuilt.levels;
      slot.street = canopyBuilt.street;
      slot.streetCount = street?.count ?? 0;
    } else {
      const g = stillGroup();
      for (const m of [instanced("broadleaf", decor.broadleaf, 1), instanced("conifer", decor.conifer, 1)]) {
        if (m) g.add(m);
      }
      g.visible = false;
      trees = [g];
    }
    const grass = stillGroup();
    const g = instanced("grass", decor.grass, 1);
    if (g) grass.add(g);
    grass.visible = false;
    root.add(...trees, grass);
    slot.trees = trees;
    slot.grass = grass;
    slot.level = null;
    slot.treeCount = decor.broadleaf.count + decor.conifer.count;
    slot.grassCount = decor.grass.count;
  }

  let shown = { trees: 0, grass: 0 };
  const lastEye = new Vector3();
  let looked = false;

  function drop(slot: ChunkSlot): void {
    for (const group of [...(slot.trees ?? []), slot.grass]) {
      if (!group) continue;
      group.removeFromParent();
      group.traverse((o) => {
        if (o instanceof InstancedMesh) o.dispose();
      });
    }
    slot.trees = null;
    slot.grass = null;
    slot.street = [];
    slot.streetCount = 0;
    slot.stale = false;
  }

  /** Whether any of a slot's trees are on screen. */
  const treesShown = (slot: ChunkSlot) => slot.trees?.some((g) => g.visible) ?? false;

  return {
    update(eye, budgetMs = BUILD_MS_PER_FRAME) {
      const start = performance.now();
      let built = false;
      const next = { trees: 0, grass: 0 };
      const canBuild = () => !built || performance.now() - start < budgetMs;
      // Chunks whose mask or look changed first: they are on screen with
      // decoration that may stand on a new road or lot, or is drawn the old
      // way. The old meshes go only once the new ones are built, so the
      // chunk is never drawn bare.
      slots.forEach((slot, index) => {
        if (!slot.stale) return;
        if (eye.distanceTo(slot.centre) >= DECOR.trees.drawDistance) drop(slot);
        else if (canBuild()) {
          drop(slot);
          build(slot, index);
          built = true;
        }
      });
      slots.forEach((slot, index) => {
        const distance = eye.distanceTo(slot.centre);
        const wantTrees = distance < DECOR.trees.drawDistance;
        if (wantTrees && !slot.trees && canBuild()) {
          build(slot, index);
          built = true;
        }
        const wantGrass = distance < DECOR.grass.drawDistance;
        if (slot.trees) {
          // One group is the low-poly trees; several are the canopy trees' levels, of which one draws.
          if (slot.trees.length > 1) slot.level = canopyLevel(distance, slot.level);
          slot.trees.forEach((g, l) => {
            g.visible = wantTrees && (slot.trees?.length === 1 || l === slot.level);
          });
        }
        if (slot.grass) slot.grass.visible = wantGrass;
        const wantStreet = wantTrees && band === "street" && groundReach(eye, slot.centre) <= STREET_PROPS.trees.drawWithin;
        for (const mesh of slot.street) mesh.visible = wantStreet;
        if (slot.trees && wantTrees) next.trees += slot.treeCount - (wantStreet ? 0 : slot.streetCount);
        if (slot.grass && wantGrass) next.grass += slot.grassCount;
      });
      shown = next;
      lastEye.copy(eye);
      looked = true;
    },
    counts: () => shown,
    pending() {
      if (!looked) return 0;
      let n = 0;
      for (const slot of slots) if ((slot.stale || !slot.trees) && lastEye.distanceTo(slot.centre) < DECOR.trees.drawDistance) n++;
      return n;
    },
    refresh(chunks) {
      const dropped: number[] = [];
      for (const c of chunks) {
        const slot = slots[c];
        if (!slot?.trees) continue;
        if (keyOf(c, roadMask(c)) === slot.maskKey) continue;
        // Out of sight, nothing blinks: it is built again when it comes back in range.
        if (treesShown(slot)) slot.stale = true;
        else drop(slot);
        dropped.push(c);
      }
      return dropped;
    },
    prepare(next) {
      if (next.canopy) canopyParts();
    },
    setLook(next) {
      if (next.canopy === look.canopy && next.cover === look.cover && next.yard === look.yard && next.street === look.street && next.dense === look.dense) return;
      const wasCanopy = look.canopy;
      look = { ...next };
      if (look.canopy) canopyParts();
      for (const slot of slots) {
        if (!slot.trees) continue;
        // Leaving the canopy trees, they go at once: their material turns Lambert with the switch, a shader no
        // precompile built, and the frames until each chunk is built again would wait on it.
        if (treesShown(slot) && !(wasCanopy && !look.canopy)) slot.stale = true;
        else drop(slot);
      }
    },
    look: () => ({ ...look }),
    setBand(next) {
      if (next === band) return;
      band = next;
      // Out of the street band at once; into it, the next update shows those near enough.
      if (band !== "street") for (const slot of slots) for (const mesh of slot.street) mesh.visible = false;
    },
    setVisible(on) {
      root.visible = on;
    },
    dispose() {
      parent.remove(root);
      for (const g of Object.values(geometries)) g.dispose();
      treeMaterial.dispose();
      grassMaterial.dispose();
      root.traverse((o) => {
        if (o instanceof InstancedMesh) o.dispose();
      });
      if (canopy) {
        for (const model of canopy.models.values()) for (const g of model.levels) g.dispose();
        canopy.atlas.dispose();
        canopy.material.dispose();
      }
    },
  };
}
