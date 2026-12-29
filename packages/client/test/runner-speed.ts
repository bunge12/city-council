// How fast this runner is, from a fixed piece of work timed before the soak
// hour (#1014). The soak's steps take about 1.4 times as long on CI's
// slowest runners as on its fastest, all of them, so a fixed 20 ms limit
// that a fast runner meets with room fails a slow one on steps the code
// did nothing wrong in. The soak widens the limit by how much longer than
// a fast runner this one takes over the same work, and never narrows it.
//
// The work is the sim's kind of work and none of its code, so a change that
// makes the sim slower is not measured here and still fails the soak: it
// walks typed arrays in an order that misses the cache, as the sim's
// lookups by id do, works out square roots over a long array, and allocates
// and drops small typed arrays, as a step's scratch does. It is timed on
// the thread's own clock, as the soak times its steps, and the fastest of
// several runs is kept, so a pause on the runner does not count.

/** Elements of the array the walk reads: 32 MB, past every runner's cache. */
const WALK = 1 << 23;
/** Reads a run makes of it. */
const READS = 1 << 18;
/** Elements of the array the square roots go over. */
const ROOTS = 1 << 21;
/** Small arrays a run makes and drops. */
const ARRAYS = 10_000;
/** Runs, of which the fastest counts. */
const RUNS = 15;

let walk: Int32Array | null = null;

/** The order the walk reads in: a fixed permutation, one cycle through every element. */
function walkOrder(): Int32Array {
  if (walk) return walk;
  const next = new Int32Array(WALK);
  const order = new Int32Array(WALK);
  for (let i = 0; i < WALK; i++) order[i] = i;
  // A fixed shuffle (Sattolo's), from a fixed seed: the same cycle on every runner.
  let seed = 2026;
  for (let i = WALK - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    const j = (seed >>> 1) % i;
    const t = order[i] as number;
    order[i] = order[j] as number;
    order[j] = t;
  }
  for (let i = 0; i < WALK; i++) next[order[i] as number] = order[(i + 1) % WALK] as number;
  walk = next;
  return next;
}

/** One run of the work; returns a figure from it so nothing is left out as unused. */
function work(): number {
  const next = walkOrder();
  let at = 0;
  for (let i = 0; i < READS; i++) at = next[at] as number;
  const roots = new Float64Array(ROOTS);
  let sum = 0;
  for (let i = 0; i < ROOTS; i++) {
    roots[i] = Math.sqrt(i * 1.5 + at);
    sum += roots[i] as number;
  }
  for (let i = 0; i < ARRAYS; i++) {
    const scratch = new Float64Array(16);
    scratch[i & 15] = sum;
    sum += scratch[(i + 1) & 15] as number;
  }
  return sum + at;
}

/** This runner's time for the work: the fastest of `RUNS` runs on `clockMs`, the thread's time in milliseconds. */
export function runnerWorkMs(clockMs: () => number): { ms: number; runs: number[] } {
  walkOrder();
  // Once before timing, so the engine has compiled it.
  work();
  const runs: number[] = [];
  let keep = 0;
  for (let k = 0; k < RUNS; k++) {
    const t0 = clockMs();
    keep += work();
    runs.push(clockMs() - t0);
  }
  if (Number.isNaN(keep)) throw new Error("the runner's work gave no number");
  return { ms: Math.min(...runs), runs };
}

/** How many times the soak's step limit widens on a runner whose work took `ms`: its time over `referenceMs`, at least 1 and at most `most`. */
export function runnerScale(ms: number, referenceMs: number, most: number): number {
  if (!(ms > 0) || !(referenceMs > 0)) return 1;
  return Math.min(most, Math.max(1, ms / referenceMs));
}
