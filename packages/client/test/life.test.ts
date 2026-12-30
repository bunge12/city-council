// Issue M5.5-15 (#668): clouds, smoke and swaying trees. The shaders are
// checked in the browser (e2e/life.spec.ts); here, the presets that draw
// them, where the industrial models say smoke rises, and how the smoke
// layer gathers and lays out its puffs.
import { describe, expect, it } from "vitest";
import { Scene } from "three/webgpu";
import { BUILDING_TYPES, CHUNKS_PER_SIDE, CHUNK_SIZE } from "@city-council/sim";
import { SMOKE, featureOn } from "../src/render/config";
import { createSmoke, nearSources, puffGeometry } from "../src/render/smoke";
import { SMOKE_KIND, SMOKE_SPOT_STRIDE } from "../src/theme/model";
import { NORTH_AMERICAN } from "../src/theme/north-american";

const theme = NORTH_AMERICAN;

/** Every smoke spot of every model of `id` at its narrowest lot, and the model's highest vertex. */
function spotsOf(id: string): { spots: Float32Array | undefined; top: number }[] {
  const t = BUILDING_TYPES.find((type) => type.id === id);
  if (!t) throw new Error(`no type ${id}`);
  const out = [];
  for (let model = 0; model < theme.modelCount(id); model++) {
    const m = theme.model(id, model, t.width[0], theme.modelDepth(id));
    let top = 0;
    for (let v = 1; v < m.positions.length; v += 3) top = Math.max(top, m.positions[v] ?? 0);
    out.push({ spots: m.smokeSpots, top });
  }
  return out;
}

describe("the clouds, the smoke and the trees' sway by preset", () => {
  it("draws clouds and smoke from Balanced and sways the trees at High, on either backend", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(featureOn("clouds", "low", backend)).toBe(false);
      expect(featureOn("clouds", "balanced", backend)).toBe(true);
      expect(featureOn("smoke", "low", backend)).toBe(false);
      expect(featureOn("smoke", "balanced", backend)).toBe(true);
      expect(featureOn("swayingTrees", "balanced", backend)).toBe(false);
      expect(featureOn("swayingTrees", "high", backend)).toBe(true);
    }
  });
});

describe("where smoke and steam rise", () => {
  it("rises from the top of every factory stack, and from no house or office", () => {
    const factories = spotsOf("medium-factory");
    expect(factories.every((f) => (f.spots?.length ?? 0) > 0)).toBe(true);
    for (const { spots, top } of factories) {
      for (let k = 0; spots && k < spots.length; k += SMOKE_SPOT_STRIDE) {
        // A stack is the highest thing on a factory: its smoke leaves from the top of it.
        expect(spots[k + 1]).toBeCloseTo(top, 3);
        expect(spots[k + 3]).toBe(SMOKE_KIND.smoke);
      }
    }
    for (const id of ["single-family-home", "apartments", "office-tower", "warehouse"]) {
      for (const { spots } of spotsOf(id)) expect(spots, id).toBeUndefined();
    }
  });

  it("lets nothing rise from storage tanks, only from the hall's stacks", () => {
    for (const { spots, top } of [...spotsOf("tank-farm"), ...spotsOf("processing-plant")]) {
      for (let k = 0; spots && k < spots.length; k += SMOKE_SPOT_STRIDE) {
        // The hall's stacks stand above the tanks, so a spot at a tank's top would sit below the model's top.
        expect(spots[k + 1]).toBeCloseTo(top, 3);
        expect(spots[k + 3]).toBe(SMOKE_KIND.smoke);
      }
    }
  });
});

describe("materials plants' stacks and vents (M5.7-05)", () => {
  const plants = BUILDING_TYPES.filter((t) => t.makes === "materials").map((t) => t.id);

  it("gives every plant three models or more, and some smoke or steam to each type", () => {
    expect(plants.length).toBeGreaterThanOrEqual(3);
    for (const id of plants) {
      expect(theme.modelCount(id), id).toBeGreaterThanOrEqual(3);
      expect(spotsOf(id).some((m) => (m.spots?.length ?? 0) > 0), id).toBe(true);
    }
  });

  it("lets smoke rise from the tops of stacks and steam from roof vents, nowhere low", () => {
    for (const id of plants) {
      for (const { spots } of spotsOf(id)) {
        for (let k = 0; spots && k < spots.length; k += SMOKE_SPOT_STRIDE) {
          const kind = spots[k + 3];
          expect([SMOKE_KIND.smoke, SMOKE_KIND.steam], id).toContain(kind);
          // A stack rises well over its hall; a vent stands on the hall's roof, a storey or more up.
          expect(spots[k + 1] ?? 0, id).toBeGreaterThan(kind === SMOKE_KIND.smoke ? 15 : 5);
        }
      }
    }
  });
});

describe("the smoke layer's puffs", () => {
  /** One source in each of two chunks, in the world: x, height, z and kind. */
  const near = [CHUNK_SIZE * 10 + 5, 30, CHUNK_SIZE * 10 + 5, SMOKE_KIND.smoke];
  const far = [CHUNK_SIZE * 10 + 5 + SMOKE.range + CHUNK_SIZE, 20, CHUNK_SIZE * 10 + 5, SMOKE_KIND.steam];
  const spotsIn = (chunk: number): Float32Array | null => {
    const at = (s: number[]) => Math.floor((s[2] ?? 0) / CHUNK_SIZE) * CHUNKS_PER_SIDE + Math.floor((s[0] ?? 0) / CHUNK_SIZE);
    if (chunk === at(near)) return Float32Array.from(near);
    if (chunk === at(far)) return Float32Array.from(far);
    return null;
  };

  it("takes the sources within its range of the camera and leaves the rest", () => {
    expect(Array.from(nearSources(CHUNK_SIZE * 10, CHUNK_SIZE * 10, spotsIn))).toEqual(near);
  });

  it("lays out a quad for each puff, every corner at its source, each puff a share of the life behind the last", () => {
    const g = puffGeometry(Float32Array.from([...near, ...far]));
    const puffs = 2 * SMOKE.puffs;
    expect(g.getAttribute("position").count).toBe(puffs * 4);
    expect(g.getIndex()?.count).toBe(puffs * 6);
    const position = g.getAttribute("position");
    for (let v = 0; v < SMOKE.puffs * 4; v++) expect([position.getX(v), position.getY(v), position.getZ(v)]).toEqual(near.slice(0, 3));
    const puff = g.getAttribute("smokePuff");
    const starts = new Set<number>();
    for (let p = 0; p < SMOKE.puffs; p++) starts.add(puff.getX(p * 4));
    expect(starts.size).toBe(SMOKE.puffs);
    // The second source's puffs are steam.
    expect(puff.getZ(SMOKE.puffs * 4)).toBe(SMOKE_KIND.steam);
  });

  it("draws nothing while the underground view hides it, whatever changes meanwhile, and comes back with the view closed (#1094)", () => {
    const scene = new Scene();
    const smoke = createSmoke(scene, spotsIn);
    const [x, z] = [CHUNK_SIZE * 10, CHUNK_SIZE * 10];
    const none = { sources: 0, puffs: 0 };
    const one = { sources: 1, puffs: SMOKE.puffs };
    smoke.setShown(true);
    smoke.update(x, z, 0);
    expect(scene.getObjectByName("smoke")?.visible).toBe(true);
    expect(smoke.stats()).toEqual(one);

    smoke.setVisible(false);
    expect(scene.getObjectByName("smoke")?.visible).toBe(false);
    expect(smoke.drawing()).toBe(false);
    expect(smoke.stats()).toEqual(none);
    // The camera moves off and back, finding the stack afresh, and the preset is set again: still hidden.
    smoke.update(x + SMOKE.range * 3, z, 0);
    smoke.update(x, z, 0);
    smoke.setShown(true);
    expect(smoke.drawing()).toBe(false);

    smoke.setVisible(true);
    expect(smoke.drawing()).toBe(true);
    expect(smoke.stats()).toEqual(one);
    // At a preset without smoke, closing the view does not bring it back.
    smoke.setShown(false);
    smoke.setVisible(true);
    expect(smoke.drawing()).toBe(false);
    smoke.dispose();
  });
});
