// Where derived data is kept (PRD, "Derived data is rebuilt, never saved").
//
// Each derived structure is kept by the state object it comes from, in a
// WeakMap, so a city that is dropped takes its structures with it. A
// WeakMap alone made the sim thread's major collections long (#612): an
// entry's value is an ephemeron, and a large structure reachable only
// through one, such as the building index or the grower's candidates, which
// both hold the zoning cell index, was marked in the collection's final
// pause, on one thread. On the 200,000 city most of those pauses took 30 to
// 140 ms, nearly all of it ephemeron marking. A `DerivedCache` also holds
// the entry it last read or wrote strongly, so the structures of the city
// in play are reachable without the WeakMap and are marked with the rest
// of the heap, mostly while the sim runs. It keeps no more than that one
// entry: an older city's entry goes once a newer city is read through the
// same cache, as with a WeakMap. A cache the newer city never reads keeps
// the older city's entry until it does.
//
// So the city in play must be the last thing each cache read. Reading one
// with a copy of state, such as a clone, a preview or a replay, inside a
// tick moves the hold to the copy, and the pauses come back.

/** A WeakMap that also holds the entry it last read or wrote, and no other, strongly. */
export class DerivedCache<K extends object, V> {
  private readonly map = new WeakMap<K, V>();
  private newestKey: K | undefined = undefined;
  private newestValue: V | undefined = undefined;

  get(key: K): V | undefined {
    if (key === this.newestKey) return this.newestValue;
    const value = this.map.get(key);
    if (value !== undefined) this.hold(key, value);
    return value;
  }

  set(key: K, value: V): this {
    this.map.set(key, value);
    this.hold(key, value);
    return this;
  }

  has(key: K): boolean {
    return key === this.newestKey || this.map.has(key);
  }

  delete(key: K): boolean {
    if (key === this.newestKey) this.hold(undefined, undefined);
    return this.map.delete(key);
  }

  private hold(key: K | undefined, value: V | undefined): void {
    this.newestKey = key;
    this.newestValue = value;
  }
}
