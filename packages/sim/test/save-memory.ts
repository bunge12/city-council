import { mkdirSync, writeFileSync } from "node:fs";
import { expect } from "vitest";
import { captureState, createCaptureBuffers, serialize, type ScaleCityResidents, type SimState } from "../src/index";

// Count backing allocations, including spare capacity, once across all views.
function bytes(root: unknown, seen: Set<ArrayBufferLike>): number {
  let total = 0;
  function visit(value: unknown): void {
    if (ArrayBuffer.isView(value)) {
      if (!seen.has(value.buffer)) {
        seen.add(value.buffer);
        total += value.buffer.byteLength;
      }
    } else if (value && typeof value === "object") {
      for (const child of Object.values(value)) visit(child);
    }
  }
  visit(root);
  return total;
}

export function checkSaveMemory(state: SimState, residents: ScaleCityResidents | 0): void {
  const pool = createCaptureBuffers();
  function sample() {
    const copy = captureState(state, pool);
    const snapshot = serialize(copy);
    const seen = new Set<ArrayBufferLike>();
    const live = bytes(state, seen);
    const capture = bytes(copy, seen);
    const output = bytes(snapshot, seen);
    const buffers = new Set(pool.arrays.values());
    const retained = [...buffers].reduce((sum, b) => sum + b.byteLength, 0);
    const spare = [...buffers].reduce((sum, b) => sum + (seen.has(b) ? 0 : b.byteLength), 0);
    return { live, capture, output, retained, spare, peak: live + capture + output + spare };
  }
  const warm = sample();
  const samples = [warm, sample(), sample()];
  const peak = Math.max(...samples.map(s => s.peak));
  const growth = Math.max(...samples.map(s => s.retained - warm.retained));
  // Measured at a5c7d64 plus 5%, rounded up to whole MiB (KiB for empty).
  // #1001 keeps two earlier passes' routing times in the traffic, two more
  // per-period arrays: measured again with them plus 5% (main f2c52c2 peaked
  // at 39 KiB, 89, 96 and 104 MiB; with them 40 KiB, 101, 108 and 116 MiB).
  // The empty city again for the trips by mode (#1061): the traffic and
  // the statistics gain five arrays, empty in a new city, whose entries the
  // save writes anyway. Main 7de687a, with the bus stops and lines, peaked
  // at 43,972 bytes, 60 under the 43 KiB; with them 45,084. Plus 5%.
  // The empty city again for the bus trips (#1063): the line paths gain
  // their riders and the state the bus trips, ten arrays empty in a new
  // city whose entries the save writes anyway. With them 50,100. Plus 5%.
  // The 50,000 city again for its bus network (#1063): 406 stops and 56
  // lines, and their paths, took it to 112,206,580 bytes, 9 KB past its
  // 107 MiB, which M6's other state had already filled. Plus 5%.
  // The 200,000 and 500,000 cities again for the bike's rows of the travel
  // table (#1065): their saves hold the last whole table, which doubles
  // with them, in the state, its capture and its bytes. They peaked at
  // 121,366,096 and 129,630,148 bytes. Plus 5%.
  const limit = residents === 0 ? 52 * 1024 : { 50000: 113, 200000: 122, 500000: 130 }[residents] * 1024 ** 2;
  const report = JSON.stringify({ residents, samples, peak, growth, limit, growthLimit: 0 });
  mkdirSync("test-results", { recursive: true });
  writeFileSync(`test-results/save-memory-${residents}.json`, report);
  expect(peak, report).toBeLessThanOrEqual(limit);
  expect(growth, report).toBe(0);
}
