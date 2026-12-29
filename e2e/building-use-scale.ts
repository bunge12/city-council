import { expect, type Page, type TestInfo } from "@playwright/test";
import { buildingCount, deserialize, serialize } from "../packages/sim/src/index";
import { bandFigures, checkBands, measureBands, openTown, scaleCity, writeReport, type BandName } from "./building-lod-helpers";
import { setBuildingUse } from "./building-fixtures";

// Issue M3-17: the scale town with a tenth of its buildings abandoned, every
// building whose id is a multiple of ten. A vacant or abandoned building is
// drawn as a tint of the forms it already had, so the draw calls in each
// band must be the plain town's and the frame time within a few percent of
// it (building-lod-scale.spec.ts and building-lod-scale-balanced-<band>.spec.ts),
// written to test-results/building-use-report-<preset>.json for the pull
// request. CI runners have no GPU and draw in software, so the frame times
// only catch a gross regression; the numbers are the point.
//
// Each preset has a spec file of its own, building-use-scale.spec.ts for Low,
// so CI deals them to different runners: the two in one file took up to 21
// minutes on an AMD EPYC 7763 once M5.5 made Balanced dearer, past the perf
// limit's share (issue #739). The Balanced file grew to 26 minutes on its
// own (issue #804), so each band at Balanced has a file of its own too,
// building-use-scale-balanced-<band>.spec.ts.

declare const window: { cityCouncil: { renderStatus(): { backend: string } | null; view: Promise<{ buildingUse(id: number): number | null }> } };

/** The scale town with every tenth building abandoned, made once. */
let built: { bytes: Uint8Array; abandoned: number[] } | null = null;
function abandonedTown(): { bytes: Uint8Array; abandoned: number[] } {
  if (built) return built;
  // A copy at offset 0: the town's bytes are a Node Buffer, which the reader does not take as it is.
  const { state, pagedLog } = deserialize(new Uint8Array(scaleCity().bytes));
  const abandoned: number[] = [];
  state.buildings.flags.forEach((f, id) => {
    if ((f & 1) === 0 || id % 10 !== 0) return;
    setBuildingUse(state, id, "abandoned");
    abandoned.push(id);
  });
  expect(abandoned.length).toBeGreaterThan(buildingCount(state.buildings) / 11);
  built = { bytes: serialize(state, pagedLog), abandoned };
  return built;
}

/** Frame time and draw calls in each band of the abandoned town at `preset`, or in `band` alone, with the page at `MEASURE_VIEWPORT`. */
export async function buildingUseScale(page: Page, testInfo: TestInfo, preset: "low" | "balanced", band?: BandName): Promise<void> {
  const { bytes, abandoned } = abandonedTown();
  await openTown(page, bytes);
  expect(await page.evaluate(async (id) => (await window.cityCouncil.view).buildingUse(id), abandoned[0] ?? -1)).toBe(2);
  const backend = (await page.evaluate(() => window.cityCouncil.renderStatus()))?.backend ?? "none";
  const bands = await measureBands(page, testInfo, preset, undefined, undefined, band);
  const name = band ? `${preset}-${band}` : preset;
  const where = band ? `, ${band} band` : "";
  await writeReport(testInfo, `M3-17 scale town, a tenth abandoned, at ${preset}${where}`, `building-use-report-${name}.json`, { backend, abandoned: abandoned.length, [preset]: bands });
  bandFigures(`building-use-${name}`, `scale town, a tenth abandoned, ${preset}${where}, ${backend}`, bands);
  checkBands(bands);
}
