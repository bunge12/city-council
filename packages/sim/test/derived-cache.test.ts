import { describe, expect, it } from "vitest";
import { DerivedCache } from "../src/derived-cache";
import { prepareDerived } from "../src/derived";
import { step } from "../src/step";
import { commuteTown } from "./commute-town";

// #612: the derived caches hold the entry they last read or wrote strongly,
// so the structures of the city in play are not reachable only through a
// WeakMap, and no other, so an older city is let go as before.

/** Runs a full collection once the current job is over, which is when V8 lets a WeakRef's target go. */
async function collect(): Promise<void> {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) throw new Error("run with --expose-gc (vitest.config.ts)");
  for (let k = 0; k < 3; k++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }
}

describe("DerivedCache (#612)", () => {
  it("gets, sets, has and deletes as a WeakMap does", () => {
    const cache = new DerivedCache<object, number>();
    const a = {};
    const b = {};
    expect(cache.get(a)).toBeUndefined();
    expect(cache.has(a)).toBe(false);
    expect(cache.set(a, 1)).toBe(cache);
    cache.set(b, 2);
    expect(cache.get(a)).toBe(1);
    expect(cache.get(b)).toBe(2);
    expect(cache.has(b)).toBe(true);
    cache.set(b, 3);
    expect(cache.get(b)).toBe(3);
    expect(cache.delete(b)).toBe(true);
    expect(cache.has(b)).toBe(false);
    expect(cache.get(b)).toBeUndefined();
    expect(cache.delete(b)).toBe(false);
    expect(cache.get(a)).toBe(1);
    cache.delete(a);
    expect(cache.get(a)).toBeUndefined();
  });

  it("holds the entry it last read or wrote, and lets an older one go", async () => {
    const cache = new DerivedCache<object, object>();
    let older: object | null = {};
    let newer: object | null = {};
    const olderValue = new WeakRef(cache.set(older, { big: new Float64Array(1000) }).get(older) as object);
    const newerValue = new WeakRef(cache.set(newer, { big: new Float64Array(1000) }).get(newer) as object);
    older = null;
    newer = null;
    await collect();
    expect(olderValue.deref()).toBeUndefined();
    // The newest stays, though nothing else holds its key.
    expect(newerValue.deref()).toBeDefined();
  });

  it("lets an older city and all its derived data go once a newer city is in play", async () => {
    let older: ReturnType<typeof commuteTown> | null = commuteTown();
    prepareDerived(older);
    for (let k = 0; k < 20; k++) step(older);
    const gone = new WeakRef(older);
    const roadsGone = new WeakRef(older.roads);
    const buildingsGone = new WeakRef(older.buildings);
    const popsGone = new WeakRef(older.pops);
    older = null;
    const newer = commuteTown();
    prepareDerived(newer);
    for (let k = 0; k < 20; k++) step(newer);
    await collect();
    expect(gone.deref()).toBeUndefined();
    expect(roadsGone.deref()).toBeUndefined();
    expect(buildingsGone.deref()).toBeUndefined();
    expect(popsGone.deref()).toBeUndefined();
  });
});
