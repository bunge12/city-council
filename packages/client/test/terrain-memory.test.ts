import { mkdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { Mesh, MeshBasicMaterial, PerspectiveCamera, type BufferGeometry } from "three/webgpu";
import { generateTerrain } from "@city-council/sim";
import { createTerrainLods } from "../src/render/terrain-lod";

it("bounds terrain buffers on the Low memory tour and retains no extra bytes on repeats", () => {
  const material = new MeshBasicMaterial();
  const chunks = createTerrainLods(generateTerrain(1), material);
  const camera = new PerspectiveCamera();
  for (const lod of chunks.lods) lod.updateMatrixWorld();

  function sample() {
    const indices = new Set<ArrayBufferLike>();
    const vertices = new Set<ArrayBufferLike>();
    for (const lod of chunks.lods) {
      for (const { object } of lod.levels) {
        if (!(object instanceof Mesh)) throw new Error("Missing terrain mesh");
        const geometry: BufferGeometry = object.geometry;
        if (geometry.index) indices.add(geometry.index.array.buffer);
        for (const attribute of Object.values(geometry.attributes)) vertices.add(attribute.array.buffer);
      }
    }
    const bytes = (buffers: Set<ArrayBufferLike>) => [...buffers].reduce((sum, b) => sum + b.byteLength, 0);
    return { vertices: bytes(vertices), indices: bytes(indices) };
  }

  function tour() {
    for (const h of [300, 1500, 8400, 300]) {
      camera.position.set(5592, h, 1700 + h * 0.7);
      camera.updateMatrixWorld();
      for (const lod of chunks.lods) lod.update(camera);
    }
    return sample();
  }

  const open = sample();
  const warm = tour();
  const samples = [open, warm, tour(), tour()];
  const peak = Math.max(...samples.map(s => s.vertices + s.indices));
  const growth = Math.max(...samples.slice(1).map(s => s.vertices + s.indices - warm.vertices - warm.indices));
  const limit = 9 * 1024 ** 2;
  const report = JSON.stringify({ samples, peak, growth, limit, growthLimit: 0 });
  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/terrain-memory.json", report);
  chunks.dispose();
  material.dispose();
  expect(peak, report).toBeLessThanOrEqual(limit);
  expect(growth, report).toBe(0);
});
