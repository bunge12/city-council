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
  // Then 3 MiB more at each size for the delay spilled back (#954): a 16-bit
  // figure for each segment, period and direction, in state and in the
  // assignment in flight, measured at 2.8 MB over main on each scale city.
  const limit = residents === 0 ? 40 * 1024 : { 50000: 95, 200000: 102, 500000: 110 }[residents] * 1024 ** 2;
  const report = JSON.stringify({ residents, samples, peak, growth, limit, growthLimit: 0 });
  mkdirSync("test-results", { recursive: true });
  writeFileSync(`test-results/save-memory-${residents}.json`, report);
  expect(peak, report).toBeLessThanOrEqual(limit);
  expect(growth, report).toBe(0);
}
