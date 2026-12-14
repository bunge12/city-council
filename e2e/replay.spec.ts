import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// The replay fixtures the Vitest suite checks in Node, replayed in the
// browser. The sim runs the same commands from the same seed, so the state
// hash must match exactly (CLAUDE.md rules 3 to 6).

interface Fixture {
  description: string;
  seed: number;
  untilTick: number;
  log: unknown[];
  hash: string;
  /** Every demand bar held at this through the replay, as the Node replay holds them (M3-07). */
  heldDemand?: number;
  /** The treasury the city starts with, as the Node replay funds it (M4-03). */
  treasury?: number;
  /** Whether the city starts with every milestone credited, as the Node replay credits it (M4-12). */
  credited?: boolean;
}

// The hook packages/client/src/main.ts puts on the page. The tooling
// tsconfig has no DOM types, so the part used here is declared.
declare const window: {
  cityCouncil: { replayCheck(seed: number, log: unknown[], untilTick: number, heldDemand: number | null, treasury: number | null, credited: boolean): { hash: string; logLength: number } };
};

const dir = new URL("../packages/sim/test/fixtures/replay/", import.meta.url);
const fixtures = readdirSync(dir)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => ({ name, fixture: JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Fixture }));

test("there are replay fixtures to check, the curves one among them", () => {
  expect(fixtures.map((f) => f.name)).toContain("curves.json");
});

// One page for every fixture since #790: each replay starts from its seed
// and leaves nothing behind in the page, and a page load in software
// rendering took longer than the replay it was for, 22 times a run. A
// fixture that gives another hash, or throws, fails softly, so the rest
// still replay and the report names each one that failed.
test("every replay fixture gives its Node hash in the browser", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.waitForFunction(() => "cityCouncil" in globalThis);
  for (const { name, fixture } of fixtures) {
    await test.step(name, async () => {
      const result = await page
        .evaluate(
          ([seed, log, untilTick, held, treasury, credited]) => window.cityCouncil.replayCheck(seed, log, untilTick, held, treasury, credited),
          [fixture.seed, fixture.log, fixture.untilTick, fixture.heldDemand ?? null, fixture.treasury ?? null, fixture.credited ?? false] as const,
        )
        .catch((error: unknown) => ({ hash: `threw: ${String(error)}`, logLength: -1 }));
      expect.soft(result.logLength, `${name}: commands in the log`).toBe(fixture.log.length);
      expect.soft(result.hash, `${name}: state hash`).toBe(fixture.hash);
    });
  }
});
