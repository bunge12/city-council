// The facade shaders at Balanced and rooms behind the glass at High (M5.5-11):
// their presets, the switch, and which shader draws each `FACADE` kind. The
// pictures themselves are checked in the look lab.
import { describe, expect, it } from "vitest";
import { Scene } from "three/webgpu";
import { FACADES, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { FACADE } from "../src/theme/model";
import { FACADE_SHADERS, ROOM_SHADERS, SHADERS, facadeLookNow, kindsOf, setFacades, setRooms } from "../src/render/facades";
import { createBuildingLayer } from "../src/render/building-meshes";
import { NORTH_AMERICAN } from "../src/theme/north-american";

describe("the facade shaders' presets", () => {
  it("draw at Balanced and High, and not at Low", () => {
    expect(VISUAL_FEATURES.facades).toBe("balanced");
    expect(featureOn("facades", "low", "webgpu")).toBe(false);
    expect(featureOn("facades", "balanced", "webgl2")).toBe(true);
    expect(featureOn("facades", "high", "webgpu")).toBe(true);
  });

  it("show the rooms behind the glass at High only, on both backends", () => {
    expect(VISUAL_FEATURES.rooms).toBe("high");
    expect(featureOn("rooms", "balanced", "webgpu")).toBe(false);
    expect(featureOn("rooms", "high", "webgl2")).toBe(true);
    expect(featureOn("rooms", "high", "webgpu")).toBe(true);
  });

  it("draw only where the materials are physically based, whose shader alone carries them", () => {
    for (const preset of ["low", "balanced", "high"] as const) {
      for (const backend of ["webgl2", "webgpu"] as const) {
        if (featureOn("facades", preset, backend)) expect(featureOn("physicalMaterials", preset, backend)).toBe(true);
      }
    }
  });

  it("switch with one uniform each", () => {
    setFacades(true);
    setRooms(true);
    expect(facadeLookNow()).toEqual({ facades: true, rooms: true });
    setFacades(false);
    setRooms(false);
    expect(facadeLookNow()).toEqual({ facades: false, rooms: false });
  });
});

describe("which shader draws each facade kind", () => {
  it("names every FACADE kind", () => {
    expect(Object.keys(FACADE_SHADERS).sort()).toEqual(Object.keys(FACADE).sort());
  });

  it("maps every wall's kind to exactly one shader, and the car park's lines and no facade to none", () => {
    for (const [name, code] of Object.entries(FACADE)) {
      const shader = FACADE_SHADERS[name as keyof typeof FACADE];
      const drawnBy = SHADERS.filter((s) => kindsOf(s).includes(code));
      if (name === "none" || name === "bays") {
        expect(shader).toBeNull();
        expect(drawnBy).toEqual([]);
      } else {
        expect(shader).not.toBeNull();
        expect(drawnBy).toEqual([shader]);
      }
    }
  });

  it("gives the masonry to windows, the curtain wall to curtains, and the ribbons to bands", () => {
    expect(kindsOf("masonry")).toEqual([FACADE.windows]);
    expect(kindsOf("curtain")).toEqual([FACADE.curtain]);
    expect(kindsOf("ribbon")).toEqual([FACADE.bands]);
    expect(kindsOf("shopfront")).toEqual([FACADE.storefront]);
    expect(kindsOf("door")).toEqual([FACADE.doors]);
  });

  it("puts a room behind every kind with glass, and none behind a door or a shopfront", () => {
    expect([...ROOM_SHADERS].sort()).toEqual(SHADERS.filter((s) => s !== "door" && s !== "shopfront").sort());
  });
});

describe("the facades' figures", () => {
  it("keep their detail fades and room sizes in order", () => {
    expect(FACADES.detailFade[0]).toBeLessThan(FACADES.detailFade[1]);
    expect(FACADES.rooms.meanFade[0]).toBeLessThan(FACADES.rooms.meanFade[1]);
    // The rooms fade to their mean before the detail fades to Low's pattern, so no room shows on a far wall.
    expect(FACADES.rooms.meanFade[1]).toBeLessThanOrEqual(FACADES.detailFade[1]);
    expect(FACADES.rooms.bayMetres[0]).toBeLessThan(FACADES.rooms.bayMetres[1]);
    expect(FACADES.rooms.floorMetres[0]).toBeLessThan(FACADES.rooms.floorMetres[1]);
  });

  it("make the glass less metal with a room behind it, so the room shows", () => {
    expect(FACADES.rooms.glass.metalness).toBeLessThan(NORTH_AMERICAN.surfaces.glass.metalness);
  });

  it("build into the buildings' materials", () => {
    const layer = createBuildingLayer(new Scene(), { buildingsInChunk: () => [], buildingChunk: () => -1 }, NORTH_AMERICAN, () => 0);
    expect(layer).toBeTruthy();
    layer.dispose();
  });
});
