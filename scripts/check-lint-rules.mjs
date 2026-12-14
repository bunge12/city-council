// Proves the rule-1/2/3/4/6/8 lint rules still fire. Each case lints a snippet as if
// it lived at `file` and checks which rule reports it. Run by `pnpm lint`.
// Then proves the type scale check (scripts/check-type-scale.mjs, M5.5-16)
// still fires on a font size or weight off the scale, and passes one on it.
import { ESLint } from "eslint";
import { typeScaleProblems } from "./check-type-scale.mjs";

const cases = [
  ["packages/sim/src/x.ts", 'import { a } from "@city-council/client";\nexport { a };', "no-restricted-imports"],
  ["packages/sim/src/x.ts", 'import { a } from "@city-council/server";\nexport { a };', "no-restricted-imports"],
  ["packages/sim/src/x.ts", 'import { a } from "../../client/src/main";\nexport { a };', "no-restricted-imports"],
  ["packages/client/src/x.ts", 'import { a } from "@city-council/sim/src/index";\nexport { a };', "no-restricted-imports"],
  ["packages/client/src/x.ts", 'import { a } from "../../sim/src/index";\nexport { a };', "no-restricted-imports"],
  ["packages/server/src/x.ts", 'import { a } from "@city-council/sim/src/index";\nexport { a };', "no-restricted-imports"],
  ["packages/sim/src/x.ts", "export const a = Math.random();", "no-restricted-properties"],
  ["packages/sim/src/x.ts", "export const a = Date.now();", "no-restricted-properties"],
  ["packages/sim/src/x.ts", "export const a = performance.now();", "no-restricted-properties"],
  ["packages/sim/src/x.ts", "export const a = new Date().getTime();", "no-restricted-globals"],
  ["packages/sim/src/x.ts", "export const a = crypto.randomUUID();", "no-restricted-globals"],
  ["packages/sim/src/x.ts", "setTimeout(() => undefined, 1);", "no-restricted-globals"],
  ["packages/sim/src/x.ts", "setInterval(() => undefined, 1);", "no-restricted-globals"],
  ["packages/sim/src/terrain/x.ts", "export const a = Math.sin(1);", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "export const a = Math.pow(2, 3);", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "export const a = Math.exp(1);", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "export const a = Math.log(2);", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "const { cos } = Math;\nexport const a = cos(1);", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "export const a = (n: number) => n ** 2;", "no-restricted-syntax"],
  ["packages/sim/src/terrain/x.ts", "export const a = Math.random();", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "export const a = Date.now();", "no-restricted-properties"],
  ["packages/sim/src/terrain/x.ts", "export const a = [Math.sqrt(2), Math.floor(1.5), Math.imul(3, 4)];", null],
  ["packages/sim/src/roads/x.ts", "export const a = Math.hypot(3, 4);", "no-restricted-properties"],
  ["packages/sim/src/roads/x.ts", "export const a = Math.random();", "no-restricted-properties"],
  // Since the M2 review (#147) rule 6 covers all of the sim, not only terrain and roads.
  ["packages/sim/src/zoning/x.ts", "export const a = (n: number) => n ** 2;", "no-restricted-syntax"],
  ["packages/sim/src/buildings/x.ts", "export const a = Math.atan2(1, 2);", "no-restricted-properties"],
  ["packages/sim/src/x.ts", "export const a = Math.pow(2, 3);", "no-restricted-properties"],
  ["packages/client/src/x.ts", 'import { simInfo } from "@city-council/sim";\nexport const a = [simInfo, Math.random()];', null],
  // Rules 2 and 8: UI components never import the writable state or code that writes it.
  ["packages/client/src/ui/x.tsx", 'import type { SimState } from "@city-council/sim";\nexport type A = SimState;', "no-restricted-imports"],
  ["packages/client/src/ui/x.tsx", 'import { createState } from "@city-council/sim";\nexport const a = createState;', "no-restricted-imports"],
  ["packages/client/src/ui/x.tsx", 'import { submit } from "@city-council/sim";\nexport const a = submit;', "no-restricted-imports"],
  ["packages/client/src/ui/x.tsx", 'import { SimHost } from "../protocol/host";\nexport const a = SimHost;', "no-restricted-imports"],
  ["packages/client/src/ui/x.tsx", 'import { CityStore } from "../save/store";\nexport const a = CityStore;', "no-restricted-imports"],
  ["packages/client/src/ui/x.tsx", 'import { a } from "../../../sim/src/state";\nexport { a };', "no-restricted-imports"],
  ["packages/client/src/ui/x.tsx", 'import { gameDate, type Speed } from "@city-council/sim";\nexport const a: [typeof gameDate, Speed] = [gameDate, 1];', null],
  // Rules 2 and 8 for the renderer (issue #225): nothing it draws can change the sim, so no preset or animation changes the state hash.
  ["packages/client/src/render/x.ts", 'import { submit } from "@city-council/sim";\nexport const a = submit;', "no-restricted-imports"],
  ["packages/client/src/render/x.ts", 'import { SimHost } from "../protocol/host";\nexport const a = SimHost;', "no-restricted-imports"],
  ["packages/client/src/render/x.ts", 'import { SimMirror } from "../protocol/mirror";\nexport const a = SimMirror;', "no-restricted-imports"],
  ["packages/client/src/render/x.ts", 'import { saveNow } from "../save/saver";\nexport const a = saveNow;', "no-restricted-imports"],
  ["packages/client/src/render/x.ts", 'export const a = (m: { sendCommand(t: string): void }) => m.sendCommand("SetSpeed");', "no-restricted-properties"],
  ["packages/client/src/render/x.ts", 'import type { ReadonlyDeep } from "../protocol/mirror";\nimport type { Snap } from "../tools/snap";\nimport { CHUNK_SIZE } from "@city-council/sim";\nexport type A = [ReadonlyDeep<number[]>, Snap, typeof CHUNK_SIZE];', null],
];

const eslint = new ESLint();
let failed = 0;
for (const [file, code, expected] of cases) {
  const [result] = await eslint.lintText(code, { filePath: file });
  const rules = new Set(result.messages.map((m) => m.ruleId));
  const ok = expected === null ? rules.size === 0 : rules.has(expected);
  if (!ok) {
    failed++;
    console.error(`FAIL ${file}: expected ${expected ?? "no errors"}, got [${[...rules].join(", ")}]\n  ${code}`);
  }
}
// The type scale: each snippet, the problems it should have, and whether it is index.html's own style.
const scale = { sizes: new Map([["sm", 12], ["md", 13]]), weights: new Map([["regular", 400], ["strong", 600]]), aliases: { sizes: new Set(["heading-size"]), weights: new Set(["heading-weight"]) } };
const scaleCases = [
  [".a { font-size: 14px; }", 1],
  [".a { font-size: 12px; }", 1],
  [".a { font-size: 0.9em; }", 1],
  [".a { font-size: var(--text-huge); }", 1],
  [".a { font-weight: 700; }", 1],
  [".a { font-weight: bold; }", 1],
  [".a { font: 11px/1.4 ui-monospace, monospace; }", 1],
  [".a { font: 600 var(--text-sm) system-ui; }", 1],
  ["html { font: 15px/1.4 system-ui, sans-serif; }", 1, true],
  [".a { font-size: var(--text-sm); font-weight: var(--weight-strong); }", 0],
  [".a { font: inherit; font-size: inherit; }", 0],
  [".a { font-size: var(--heading-size); font-weight: var(--heading-weight); }", 0],
  [".a { font-size: var(--panel-gap); }", 1],
  [".a { font: var(--text-sm) var(--font-ui); }", 0],
  [".a { font: var(--weight-strong) var(--text-sm) Inter, sans-serif; }", 0],
  [".a { font: small-caps var(--text-sm) var(--font-ui); }", 0],
  [".a { font: 14px var(--font-ui); }", 1],
  [".a { --text-sm: 20px; }", 1],
  [".a { --title-size: var(--text-sm); }", 1],
  [".a { font: var(--weight-strong) var(--text-md)/1.4 ui-monospace, monospace; }", 0],
  ["/* font-size: 99px */ :root { --text-xl: 99px; }", 0],
  ["html { font: 13px/1.4 system-ui, sans-serif; }", 0, true],
];
for (const [css, want, literals = false] of scaleCases) {
  const got = typeScaleProblems(css, scale, { literals });
  if (got.length !== want) {
    failed++;
    console.error(`FAIL type scale: expected ${want} problem(s), got ${got.length} [${got.join("; ")}]\n  ${css}`);
  }
}
const total = cases.length + scaleCases.length;

if (failed > 0) {
  console.error(`${failed} of ${total} lint rule checks failed`);
  process.exit(1);
}
console.log(`lint rule checks: ${total} passed`);
