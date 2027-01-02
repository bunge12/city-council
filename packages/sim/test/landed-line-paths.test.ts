// #1014: the landing of a job's line figures (`landedLinePaths`) copies each
// line's runs straight from the tables, where it built a row of every line
// and packed them again. The city must not change: this holds it to the rows'
// way on lines that take the job's figures, keep their own, go, or have none.

import { describe, expect, it } from "vitest";
import { NONE } from "../src/roads/network";
import { TRAFFIC_PERIODS } from "../src/traffic/traffic";
import { landedLinePaths, linePathsFrom, readLinePath, type LinePathRow, type LinePathState } from "../src/transit/line-paths";
import { LINE_IN_USE, isLine, lineStops, type LineState } from "../src/transit/lines";
import { STOP_IN_USE, isStop, type StopState } from "../src/transit/stops";

const P = TRAFFIC_PERIODS;

/** The landing as it was before #1014, through rows: what the copy must give, byte for byte. */
function byRows(lines: LineState, stops: StopState, old: LinePathState, routed: LinePathState): LinePathState {
  const rows: LinePathRow[] = [];
  const same = (p: LinePathRow, q: Pick<LinePathRow, "stops" | "placeSeg" | "placeAlong">): boolean =>
    p.stops.length === q.stops.length && p.stops.every((s, i) => s === q.stops[i] && p.placeSeg[i] === q.placeSeg[i] && p.placeAlong[i] === q.placeAlong[i]);
  for (let id = 0; id < lines.flags.length; id++) {
    if (!isLine(lines, id)) continue;
    const made = lines.made[id] ?? 0;
    const list = lineStops(lines, id);
    const now = { stops: list, placeSeg: list.map((s) => (isStop(stops, s) ? (stops.seg[s] ?? NONE) : NONE)), placeAlong: list.map((s) => (isStop(stops, s) ? (stops.along[s] ?? 0) : 0)) };
    if ((routed.from[id] ?? -1) >= 0 && routed.made[id] === made && same(readLinePath(routed, id), now)) rows.push(readLinePath(routed, id));
    else if ((old.from[id] ?? -1) >= 0 && old.made[id] === made) {
      const kept = readLinePath(old, id);
      rows.push({ ...kept, riders: 0, hops: kept.hops.map((hop) => ({ ...hop, riders: new Array<number>(P).fill(0) })) });
    }
  }
  return linePathsFrom(rows);
}

/** Stops 0 to 9 standing on segment 100 + id, `id * 8` along; `gone` are free ids. */
function stopsOf(gone: number[] = []): StopState {
  const n = 10;
  const stops: StopState = {
    seg: Int32Array.from({ length: n }, (_, s) => 100 + s),
    along: Int32Array.from({ length: n }, (_, s) => s * 8),
    x: new Float64Array(n),
    z: new Float64Array(n),
    flags: new Uint8Array(n).fill(STOP_IN_USE),
    placed: new Float64Array(n),
    building: new Int32Array(n).fill(NONE),
  };
  for (const s of gone) {
    stops.flags[s] = 0;
    stops.seg[s] = NONE;
    stops.along[s] = 0;
  }
  return stops;
}

/** Lines by id, each its `made` and list of stops, or null for a free id. */
function linesOf(spec: ({ made: number; stops: number[] } | null)[]): LineState {
  const n = spec.length;
  const all: number[] = [];
  const lines: LineState = { flags: new Uint8Array(n), colour: new Uint8Array(n), buses: new Uint16Array(n), made: new Float64Array(n).fill(-1), first: new Int32Array(n), count: new Uint8Array(n), stops: new Int32Array(0), names: new Array<string>(n).fill("") };
  spec.forEach((line, id) => {
    lines.first[id] = all.length;
    if (line === null) return;
    lines.flags[id] = LINE_IN_USE;
    lines.buses[id] = 2;
    lines.made[id] = line.made;
    lines.count[id] = line.stops.length;
    all.push(...line.stops);
  });
  lines.stops = Int32Array.from(all);
  return lines;
}

/** A row routed on `from` for `stops` as `stopsOf()` places them, round its loop or out and back, with figures that differ by `salt`. */
function row(id: number, from: number, made: number, stops: number[], salt: number, placed: StopState = stopsOf()): LinePathRow {
  const loop = stops.length > 2 && stops[0] === stops.at(-1);
  const hopCount = loop ? stops.length - 1 : 2 * (stops.length - 1);
  return {
    id,
    from,
    made,
    stops,
    placeSeg: stops.map((s) => placed.seg[s] ?? NONE),
    placeAlong: stops.map((s) => placed.along[s] ?? 0),
    served: stops.length,
    loop,
    hops: Array.from({ length: hopCount }, (_, h) => ({
      time: Array.from({ length: P }, (_, k) => 30 + salt + h * 7 + k),
      path: Array.from({ length: 2 + ((h + salt) % 4) }, (_, e) => 2 * (salt * 10 + h + e)),
      riders: Array.from({ length: P }, (_, k) => 1000 * (salt + 1) + h * 13 + k),
    })),
    riders: 5000 + salt,
  };
}

function expectSame(a: LinePathState, b: LinePathState): void {
  expect(Object.keys(a)).toEqual(Object.keys(b));
  for (const key of Object.keys(b) as (keyof LinePathState)[]) {
    expect(a[key].constructor, key).toBe(b[key].constructor);
    expect(Array.from(a[key]), key).toEqual(Array.from(b[key]));
  }
}

describe("a job's line figures landing (#1014)", () => {
  it("gives what packing rows gave, for lines that take the job's, keep their own, go, or have none", () => {
    const stops = stopsOf([9]);
    const lines = linesOf([
      // Takes the job's.
      { made: 1, stops: [0, 1, 2] },
      // Made again under its id since the job started: keeps none, as the old ones are another line's too.
      { made: 7, stops: [1, 2] },
      // Its list changed since: keeps its own, with no riders.
      { made: 3, stops: [2, 3, 4] },
      // Deleted.
      null,
      // New since the job: none.
      { made: 9, stops: [5, 6] },
      // A stop it lists moved along its segment: keeps its own.
      { made: 5, stops: [6, 7] },
      // A stop it lists was removed: the job's placed it, so keeps its own.
      { made: 6, stops: [8, 9] },
      // A loop that takes the job's.
      { made: 8, stops: [3, 4, 5, 3] },
      // Its stop was removed before the job copied it: the job's, placed nowhere as now.
      { made: 10, stops: [8, 9] },
      // Made again under its id since the job started, while the old figures are its own: keeps those.
      { made: 11, stops: [0, 1] },
      // Out and back on two of its three stops, a hop broken: takes the job's.
      { made: 12, stops: [0, 1, 2] },
    ]);
    const moved = stopsOf();
    moved.along[7] = 99;
    const routed = linePathsFrom([
      row(0, 500, 1, [0, 1, 2], 1),
      row(1, 500, 2, [1, 2], 2),
      row(2, 500, 3, [2, 3], 3),
      row(3, 500, 4, [4, 5], 4),
      row(5, 500, 5, [6, 7], 5, moved),
      row(6, 500, 6, [8, 9], 6),
      row(7, 500, 8, [3, 4, 5, 3], 7),
      row(8, 500, 10, [8, 9], 8, stopsOf([9])),
      row(9, 500, 99, [0, 1], 9),
      { ...row(10, 500, 12, [0, 1, 2], 10), served: 2, hops: row(10, 500, 12, [0, 1], 10).hops },
    ]);
    const old = linePathsFrom([row(0, 400, 1, [0, 1], 11), row(1, 400, 2, [1, 2], 12), row(2, 400, 3, [2, 3, 4, 2], 13), row(3, 400, 4, [4, 5], 14), row(5, 400, 5, [6, 7], 15), row(6, 400, 6, [8, 9], 16), row(9, 400, 11, [0, 1], 19)]);
    const landed = landedLinePaths(lines, stops, old, routed);
    expectSame(landed, byRows(lines, stops, old, routed));
    expect(Array.from(landed.from)).toEqual([500, -1, 400, -1, -1, 400, 400, 500, 500, 400, 500]);
    expect(Array.from(landed.riders)).toEqual([5001, 0, 0, 0, 0, 0, 0, 5007, 5008, 0, 5010]);
  });

  it("ends the table at the last line that holds figures", () => {
    const stops = stopsOf();
    const lines = linesOf([{ made: 1, stops: [0, 1] }, { made: 2, stops: [2, 3] }, null, { made: 4, stops: [4, 5] }]);
    const routed = linePathsFrom([row(1, 500, 2, [2, 3], 1), row(2, 500, 3, [4, 5], 2)]);
    const landed = landedLinePaths(lines, stops, linePathsFrom([]), routed);
    expectSame(landed, byRows(lines, stops, linePathsFrom([]), routed));
    expect(landed.from.length).toBe(2);
  });

  it("gives an empty table when no line holds figures", () => {
    const lines = linesOf([{ made: 1, stops: [0, 1] }]);
    const empty = linePathsFrom([]);
    expectSame(landedLinePaths(lines, stopsOf(), empty, empty), byRows(lines, stopsOf(), empty, empty));
  });
});
