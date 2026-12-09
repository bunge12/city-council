import { describe, expect, it } from "vitest";
import { float } from "three/tsl";
import { PhongLightingModel, PhysicalLightingModel } from "three/webgpu";
import { MATERIALS, VISUAL_FEATURES } from "../src/render/config";
import { fakedLight, isLitMaterial, litMaterial, physicalMaterials, physicalTwin, setFinish, setPhysicalMaterials } from "../src/render/materials";
import { SURFACE } from "../src/theme/model";
import { NORTH_AMERICAN } from "../src/theme/north-american";

const inRange = (f: { roughness: number; metalness: number }) => f.roughness >= 0 && f.roughness <= 1 && f.metalness >= 0 && f.metalness <= 1;

describe("the surfaces' finishes (M5.5-05)", () => {
  it("gives every surface of the theme's models a roughness and a metalness from 0 to 1", () => {
    for (const name of Object.keys(SURFACE) as (keyof typeof SURFACE)[]) {
      const f = NORTH_AMERICAN.surfaces[name];
      expect(f, name).toBeDefined();
      expect(inRange(f), name).toBe(true);
    }
  });

  it("makes glass the smoothest and the most metal of the buildings' surfaces, so a window shows the sky", () => {
    const { glass, ...rest } = NORTH_AMERICAN.surfaces;
    for (const [name, f] of Object.entries(rest)) {
      expect(glass.roughness, name).toBeLessThan(f.roughness);
      expect(glass.metalness, name).toBeGreaterThan(f.metalness);
    }
  });

  it("gives every other lit surface its figures from 0 to 1", () => {
    for (const [name, f] of Object.entries(MATERIALS)) expect(inRange(f), name).toBe(true);
  });

  it("are on at Balanced, with the sky's light, and not at Low", () => {
    expect(VISUAL_FEATURES.physicalMaterials).toBe("balanced");
    expect(VISUAL_FEATURES.skyLight).toBe("balanced");
  });
});

describe("a lit material", () => {
  it("is lit as Lambert at Low and as a physically based material above it, one object either way", () => {
    setPhysicalMaterials(false);
    const m = litMaterial({ vertexColors: true });
    setFinish(m, MATERIALS.roadSurface);
    expect(isLitMaterial(m)).toBe(true);
    expect(m.physical).toBe(false);
    expect(m.setupLightingModel()).toBeInstanceOf(PhongLightingModel);
    const version = m.version;

    setPhysicalMaterials(true);
    expect(physicalMaterials()).toBe(true);
    expect(m.physical).toBe(true);
    // Its shader is built again at the next frame that draws it.
    expect(m.version).toBeGreaterThan(version);
    expect(m.setupLightingModel()).toBeInstanceOf(PhysicalLightingModel);
    // One made after the switch is lit the same way.
    expect(litMaterial().physical).toBe(true);

    setPhysicalMaterials(false);
    expect(m.physical).toBe(false);
  });

  it("is fully diffuse and not metal until it is given a finish", () => {
    const m = litMaterial();
    expect(m.roughness).toBe(1);
    expect(m.metalness).toBe(0);
  });

  it("turns the glass's painted sky off where the sky's own light takes its place", () => {
    setPhysicalMaterials(true);
    expect(fakedLight.value).toBe(0);
    setPhysicalMaterials(false);
    expect(fakedLight.value).toBe(1);
  });

  it("has a twin for compiling a switch: lit the other way, sharing its nodes and keeping its marks", () => {
    setPhysicalMaterials(false);
    const m = litMaterial();
    m.colorNode = float(0.5);
    m.userData["overlayCover"] = 1;
    // A node kept in userData, as hazeLess keeps the road surface's haze share, stays that node.
    const share = float(0.35);
    m.userData["hazeShare"] = share;
    setFinish(m, MATERIALS.cars);
    const twin = physicalTwin(m, true);
    expect(twin).not.toBe(m);
    expect(twin.physical).toBe(true);
    expect(m.physical).toBe(false);
    expect(twin.colorNode).toBe(m.colorNode);
    expect(twin.roughnessNode).toBe(m.roughnessNode);
    expect(twin.userData["overlayCover"]).toBe(1);
    expect(twin.userData["hazeShare"]).toBe(share);
    // A switch does not reach the twin: it stands for the material as the switch will make it.
    setPhysicalMaterials(true);
    setPhysicalMaterials(false);
    expect(twin.physical).toBe(true);
    // Already lit that way: the material itself.
    expect(physicalTwin(m, false)).toBe(m);
  });
});
