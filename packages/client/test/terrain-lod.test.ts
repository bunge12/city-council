import { expect, it, vi } from "vitest";
import { Mesh, MeshBasicMaterial, PerspectiveCamera, type LOD } from "three/webgpu";
import { generateTerrain } from "@city-council/sim";
import { createTerrainLods } from "../src/render/terrain-lod";

it("builds fine terrain on first selection, shares indices and keeps it until map disposal", () => {
  const material = new MeshBasicMaterial();
  const chunks = createTerrainLods(generateTerrain(1), material);
  const [first, neighbour] = chunks.lods;
  if (!first || !neighbour) throw new Error("Expected adjacent chunks");
  const camera = new PerspectiveCamera();
  function select(chunk: LOD, distance: number) {
    chunk.updateMatrixWorld();
    camera.position.copy(chunk.position);
    camera.position.y = distance;
    camera.updateMatrixWorld();
    chunk.update(camera);
    const mesh = chunk.levels[chunk.getCurrentLevel()]?.object;
    if (!(mesh instanceof Mesh)) throw new Error("Missing terrain mesh");
    expect(mesh.geometry.getAttribute("position")).toBeDefined();
    return mesh.geometry;
  }

  const fine = first.levels[0]?.object;
  if (!(fine instanceof Mesh)) throw new Error("Missing fine level");
  select(first, 5000);
  select(first, 2500);
  select(first, 1700); // Still medium inside the hysteresis band.
  expect(fine.geometry.getAttribute("position")).toBeUndefined();
  const geometry = select(first, 1500);
  expect(geometry).toBe(fine.geometry);
  expect(geometry.boundingSphere).toBeTruthy();
  expect(geometry.index).toBeTruthy();
  expect(select(neighbour, 300).index).toBe(geometry.index);
  const positions = geometry.getAttribute("position");
  select(first, 5000);
  expect(select(first, 300).getAttribute("position")).toBe(positions);
  const dispose = vi.fn();
  geometry.addEventListener("dispose", dispose);
  chunks.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  material.dispose();
});
