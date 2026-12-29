// The soak's runner speed check (#1014): a fixed piece of work timed before
// the hour, and how much it widens the step limit.
import { describe, expect, it } from "vitest";
import { runnerScale, runnerWorkMs } from "./runner-speed";

describe("runner speed", () => {
  it("never narrows the limit, and widens it at most so far", () => {
    expect(runnerScale(20, 34, 1.75)).toBe(1);
    expect(runnerScale(34, 34, 1.75)).toBe(1);
    expect(runnerScale(51, 34, 1.75)).toBe(1.5);
    expect(runnerScale(200, 34, 1.75)).toBe(1.75);
  });

  it("leaves the limit alone when the timing gave nothing", () => {
    expect(runnerScale(0, 34, 1.75)).toBe(1);
    expect(runnerScale(Number.NaN, 34, 1.75)).toBe(1);
  });

  it("keeps the fastest run", () => {
    let now = 0;
    // Each read of the clock moves it on by a different amount, so the runs differ.
    const steps = [5, 9, 3, 7, 4, 8, 6, 2, 10, 1, 11, 12, 13, 14, 15];
    let k = 0;
    const timed = runnerWorkMs(() => (now += steps[k++ % steps.length] ?? 1));
    expect(timed.runs.length).toBeGreaterThan(1);
    expect(timed.ms).toBe(Math.min(...timed.runs));
  });
});
