// The interface's type scale (M5.5-16, #669). Every font size and weight in
// the client's CSS is one of the steps `ui.css` sets on `:root` as
// `--text-*` and `--weight-*`, so a panel cannot pick a size of its own. A
// size or weight is written as `var(--text-sm)` or `var(--weight-strong)`,
// or a name `:root` sets to one of them such as `var(--heading-size)`, or
// `inherit`. The page's own `<style>` in index.html is read before
// ui.css has loaded, so there a size may also be written as the pixels of
// one of the steps. Run by `pnpm lint`; scripts/check-lint-rules.mjs proves
// it fires.

import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CLIENT = join(root, "packages", "client");
const SCALE_FILE = join(CLIENT, "src", "ui", "ui.css");

/**
 * The steps `css` sets: `--text-*` sizes in pixels and `--weight-*` weights,
 * by name, and the names that stand for one of them, such as
 * `--heading-size: var(--text-lg)`.
 */
export function readScale(css) {
  const sizes = new Map();
  const weights = new Map();
  const aliases = { sizes: new Set(), weights: new Set() };
  // Only `:root` sets the scale, so a step cannot be overridden by a rule further down or come from a comment.
  const root = /(?:^|\})\s*:root\s*\{([^}]*)\}/.exec(stripComments(css))?.[1] ?? "";
  for (const m of root.matchAll(/--text-([a-z0-9-]+)\s*:\s*([0-9.]+)px\s*;/g)) sizes.set(m[1], Number(m[2]));
  for (const m of root.matchAll(/--weight-([a-z0-9-]+)\s*:\s*([0-9]+)\s*;/g)) weights.set(m[1], Number(m[2]));
  for (const m of root.matchAll(/--([a-z0-9-]+)\s*:\s*var\(--(text|weight)-([a-z0-9-]+)\)\s*;/g)) {
    const [, name, kind, step] = m;
    if (kind === "text" && sizes.has(step)) aliases.sizes.add(name);
    if (kind === "weight" && weights.has(step)) aliases.weights.add(name);
  }
  return { sizes, weights, aliases };
}

/** `css` without its comments, with their line breaks kept so line numbers still match. */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
}

/**
 * Each font size or weight in `css` that is off `scale`, as `line: text`.
 * With `literals`, a size may also be written as the pixels of a step.
 */
export function typeScaleProblems(css, scale, { literals = false } = {}) {
  const problems = [];
  const text = stripComments(css);
  const lineOf = (index) => text.slice(0, index).split("\n").length;
  const sizeOk = (value) => {
    if (value === "inherit") return true;
    const v = /^var\(--([a-z0-9-]+)\)$/.exec(value);
    if (v) return (v[1].startsWith("text-") && scale.sizes.has(v[1].slice(5))) || (scale.aliases?.sizes.has(v[1]) ?? false);
    const px = /^([0-9.]+)px$/.exec(value);
    return literals && px !== null && [...scale.sizes.values()].includes(Number(px[1]));
  };
  const weightOk = (value) => {
    if (value === "inherit") return true;
    const v = /^var\(--([a-z0-9-]+)\)$/.exec(value);
    return v !== null && ((v[1].startsWith("weight-") && scale.weights.has(v[1].slice(7))) || (scale.aliases?.weights.has(v[1]) ?? false));
  };
  // A step of the scale, or a name for one, set anywhere but `:root` would give a panel a size of its own.
  for (const rule of text.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (rule[1].trim() === ":root") continue;
    for (const d of rule[2].matchAll(/(--(?:text|weight)-[a-z0-9-]+)\s*:/g)) problems.push(`${lineOf(rule.index + rule[1].length + 1 + d.index)}: ${d[1]} set outside :root`);
    for (const d of rule[2].matchAll(/(--[a-z0-9-]+)\s*:\s*var\(--(?:text|weight)-/g)) problems.push(`${lineOf(rule.index + rule[1].length + 1 + d.index)}: ${d[1]} set outside :root`);
  }
  for (const m of text.matchAll(/(?<![-\w])(font-size|font-weight|font)\s*:\s*([^;}]+)/g)) {
    const [, property, raw] = m;
    const value = raw.trim().replace(/\s*!important$/, "");
    let ok;
    if (property === "font-size") ok = sizeOk(value);
    else if (property === "font-weight") ok = weightOk(value);
    else {
      // The shorthand, `[style] [weight] size[/line-height] family`: the size is the token before the
      // family or the `/`, and any other token that names a size or weight is off the scale.
      if (value === "inherit") ok = true;
      else {
        // The family starts at the first token after the size: a quoted or capitalised name, a generic
        // family, a `var(--font-*)`, or anything followed by a comma.
        const tokens = value.split(/\s*\/\s*[^\s]+\s*|\s+/).filter(Boolean);
        const family = tokens.findIndex((t, k) => k > 0 && (/^["'A-Z]/.test(t) || /^var\(--font-/.test(t) || /,$/.test(t) || /^(?:ui-|system-|sans|serif|mono|cursive|fantasy|-apple)/.test(t)));
        const head = value.includes("/") ? value.slice(0, value.indexOf("/")).trim().split(/\s+/) : tokens.slice(0, family === -1 ? tokens.length : family);
        const size = head.at(-1) ?? "";
        const before = head.slice(0, -1).filter((t) => !["italic", "oblique", "normal", "small-caps"].includes(t));
        ok = sizeOk(size) && before.every(weightOk);
      }
    }
    if (!ok) problems.push(`${lineOf(m.index)}: ${property}: ${value}`);
  }
  return problems;
}

/** The client's CSS files, under `dir`. */
function cssFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...cssFiles(path));
    else if (entry.name.endsWith(".css")) out.push(path);
  }
  return out;
}

function main() {
  const scale = readScale(readFileSync(SCALE_FILE, "utf8"));
  if (scale.sizes.size === 0 || scale.weights.size === 0) {
    console.error(`check-type-scale: ${relative(root, SCALE_FILE)} sets no --text-* sizes or --weight-* weights on :root`);
    process.exit(1);
  }
  const problems = [];
  for (const file of cssFiles(join(CLIENT, "src"))) {
    for (const p of typeScaleProblems(readFileSync(file, "utf8"), scale)) problems.push(`${relative(root, file)}:${p}`);
  }
  const html = readFileSync(join(CLIENT, "index.html"), "utf8");
  for (const block of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    const offset = html.slice(0, block.index).split("\n").length - 1;
    for (const p of typeScaleProblems(block[1], scale, { literals: true })) {
      const [line, ...rest] = p.split(":");
      problems.push(`packages/client/index.html:${Number(line) + offset}:${rest.join(":")}`);
    }
  }
  if (problems.length > 0) {
    const sizes = [...scale.sizes].map(([n, v]) => `--text-${n} (${v}px)`).join(", ");
    const weights = [...scale.weights].map(([n, v]) => `--weight-${n} (${v})`).join(", ");
    console.error(`check-type-scale: ${problems.length} font size${problems.length === 1 ? "" : "s"} or weight${problems.length === 1 ? "" : "s"} off the type scale:`);
    for (const p of problems) console.error(`  ${p}`);
    console.error(`Use one of ${sizes}, and ${weights}, from packages/client/src/ui/ui.css.`);
    process.exit(1);
  }
  console.log(`type scale: every font size and weight is on it (${scale.sizes.size} sizes, ${scale.weights.size} weights)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
