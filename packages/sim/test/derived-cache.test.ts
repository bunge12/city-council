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
    await new Promise((resolve) => setImmediate(resolve));
    gc();
  }
}

/** Sets a fresh key to a fresh value in `cache` and gives a WeakRef to the value: nothing else holds either. */
function setFresh(cache: DerivedCache<object, object>): WeakRef<object> {
  const value = { big: new Float64Array(1000) };
  cache.set({}, value);
  return new WeakRef(value);
}

/** A town stepped for two game days with its derived data built, given back only as WeakRefs to it and its parts. */
function steppedTown(): { city: WeakRef<object>; parts: WeakRef<object>[] } {
  const town = commuteTown();
  prepareDerived(town);
  for (let k = 0; k < 20; k++) step(town);
  return { city: new WeakRef(town), parts: [new WeakRef(town.roads), new WeakRef(town.buildings), new WeakRef(town.pops)] };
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
    const olderValue = setFresh(cache);
    const newerValue = setFresh(cache);
    await collect();
    expect(olderValue.deref()).toBeUndefined();
    // The newest stays, though nothing else holds its key.
    expect(newerValue.deref()).toBeDefined();
  });

  it("lets an older city and all its derived data go once a newer city does the same work", async () => {
    // Each cache lets its entry for the older city go once the newer one is read through it, so the newer city reads every cache the older one did.
    const older = steppedTown();
    const newer = steppedTown();
    await collect();
    expect(older.city.deref()).toBeUndefined();
    for (const part of older.parts) expect(part.deref()).toBeUndefined();
    // Nothing else holds the newer city: the caches hold what they last read.
    expect(newer.parts.some((part) => part.deref() !== undefined)).toBe(true);
  });
});
