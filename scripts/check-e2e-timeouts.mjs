// Checks the tests' time limits against the CI jobs that run them (issues
// #228 and #319).
//
// No test may run longer than a third of its CI job. A test that times out
// is run again, so it can use twice its limit, and the rest of its runner's
// files need the last third. A 1,200 s test that timed out twice took 40
// minutes in a 35 minute job, and GitHub stopped the job before Playwright
// wrote its report. The perf project does not retry, so a perf test may
// take half of its job.
//
// A time limit stops a test that hangs. It does not hold a test's speed,
// since a shared runner is up to twice as slow as another (issue #319):
//
// - Every perf test has the one limit in e2e/projects.json's `perfLimit`,
//   which playwright.config.ts gives the perf project. No perf spec sets a
//   limit, and the one limit is at least `timesSeconds` times the longest
//   perf file's measured seconds. The weekly timings change then fails
//   here when a spec has grown, before it times out.
// - Each Vitest config sets `testTimeout` to a minute or more, not Vitest's
//   default of 5 s.
//
// A walkthrough runner has no `files` to deal, and names the minutes of its
// Playwright run in `limit`. That must hold its plan, if it runs more than
// one spec file, and every attempt of its longest test with two minutes to
// spare, and end three minutes before its job's limit, so the report is
// written. Runners with `files` get their limit from scripts/e2e-shard.mjs,
// which holds the same.
//
// The runners and their job limits come from scripts/ci-plan.mjs, which
// ci.yml and deploy.yml take their matrices from, and this checks that they
// still do, so the limits cannot drift. It checks every runner of a push to
// main, of a pull request and of deploy.yml. perf.yml's e2e job gives the
// minutes of perf and evidence. Each spec file's projects come from
// e2e/projects.json, as in scripts/e2e-shard.mjs, and each walkthrough
// runner's tests from Playwright's list, so a renamed test that no runner
// picks fails here. Run by `pnpm lint`.

import { readFileSync, readdirSync } from "node:fs";
import { deployRunners, mainRunners, nightlyRunners, pullRequestRunners } from "./ci-plan.mjs";
import { attemptsOf, configTimeoutMs, perfLimitMs, timeouts } from "./e2e-limits.mjs";
import { walkthroughTests } from "./e2e-plan.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

/** The text of one top-level job in a workflow file, from its name to the next job. */
function jobBlock(workflow, job) {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  if (start < 0) throw new Error(`no job named ${job}`);
  const rest = workflow.slice(start + 1);
  const next = /\n {2}[\w-]+:\n/.exec(rest.slice(1));
  return next ? rest.slice(0, next.index + 1) : rest;
}

/**
 * ci.yml's e2e job and deploy.yml's walkthrough job take their runners and
 * job limits from scripts/ci-plan.mjs, or the limits checked here are not
 * the ones CI uses. Problems as messages.
 */
function workflowProblems(ci, deploy, nightly = null) {
  const wants = [
    ...(nightly === null
      ? []
      : [
          ["nightly.yml", nightly, "walkthrough", "include: ${{ fromJSON(needs.plan.outputs.walkthroughs) }}"],
          ["nightly.yml", nightly, "walkthrough", "timeout-minutes: ${{ matrix.timeout }}"],
        ]),
    ["ci.yml", ci, "e2e", "include: ${{ fromJSON(needs.changes.outputs.runners) }}"],
    ["ci.yml", ci, "e2e", "timeout-minutes: ${{ matrix.timeout }}"],
    ["deploy.yml", deploy, "walkthrough", "include: ${{ fromJSON(needs.build.outputs.walkthroughs) }}"],
    ["deploy.yml", deploy, "walkthrough", "timeout-minutes: ${{ matrix.timeout }}"],
  ];
  return wants
    .filter(([, workflow, job, line]) => !jobBlock(workflow, job).includes(line))
    .map(([name, , job, line]) => `${name}: the ${job} job needs \`${line}\`, so its runners and their limits are those of scripts/ci-plan.mjs`);
}

/**
 * A walkthrough runner's `limit` against its job and its tests, as
 * messages: it holds its plan and every attempt of its longest test with
 * two minutes to spare, and ends three minutes before its job. A runner of
 * more than one spec file gives its plan, the minutes its tests take.
 */
function limitProblems(r, specs, longestMs) {
  const problems = [];
  if (r.limit === null) return [`e2e runner ${r.id} has no files to deal, so it needs a \`limit:\` in minutes for its Playwright run`];
  if (specs > 1 && r.plan === null) problems.push(`e2e runner ${r.id} runs ${specs} spec files one after another, so it needs a \`plan:\` of the minutes they take`);
  const needMs = (r.plan ?? 0) * 60_000 + attemptsOf(r.project) * longestMs + 2 * 60_000;
  if (r.limit * 60_000 < needMs) {
    problems.push(
      `e2e runner ${r.id}'s limit of ${r.limit} minutes cannot hold ${r.plan ? `its plan of ${r.plan} minutes and ` : ""}every attempt of its longest test (${longestMs / 1000} s) with two minutes to spare: make it at least ${Math.ceil(needMs / 60_000)}`,
    );
  }
  if (r.limit > r.minutes - 3) problems.push(`e2e runner ${r.id}'s limit of ${r.limit} minutes leaves less than three of its job's ${r.minutes} to upload the report`);
  return problems;
}

/** The minutes perf.yml's e2e job gets. */
function perfMinutes(workflow) {
  const minutes = /\n {4}timeout-minutes: (\d+)\n/.exec(jobBlock(workflow, "e2e"))?.[1];
  if (!minutes) throw new Error("perf.yml's e2e job has no `timeout-minutes: N`");
  return Number(minutes);
}

/**
 * Every test limit in a file over its share of `minutes`, as a message: a
 * third for a test that is tried twice, a half for one tried once.
 */
function violations(file, source, defaultMs, minutes, jobs, attempts = 2) {
  const capMs = (minutes * 60_000) / (attempts + 1);
  const share = attempts === 1 ? "half" : "a third";
  return timeouts(source, defaultMs).flatMap(({ line, ms, text }) => {
    if (ms === null) {
      return [`${file}:${line}: ${text} cannot be checked. Give test.setTimeout a number above 0, or a const set to one in the file.`];
    }
    if (ms <= capMs) return [];
    return [
      `${file}:${line}: ${text} allows ${ms / 1000} s, over ${share} of the ${minutes} minutes of ${jobs}` +
        ` (${capMs / 1000} s).${attempts > 1 ? ` With a retry it could take ${(2 * ms) / 60_000} minutes.` : ""}`,
    ];
  });
}

/** Every limit a perf spec sets, as messages: the project has one for all of them. */
function ownPerfLimits(file, source, defaultMs) {
  return timeouts(source, defaultMs).map(
    ({ line, text }) => `${file}:${line}: ${text} sets a limit of its own. Every perf test has the one limit in e2e/projects.json's perfLimit: take this out.`,
  );
}

/** playwright.config.ts gives the perf project the limit in e2e/projects.json, or a message. */
function perfConfigProblems(config) {
  const perf = /name: "perf",[\s\S]*?\n {4}\},\n/.exec(config)?.[0] ?? "";
  if (/\btimeout: projectFiles\.perfLimit\.testMinutes \* 60_000,/.test(perf)) return [];
  return ["playwright.config.ts: the perf project needs `timeout: projectFiles.perfLimit.testMinutes * 60_000,`, the one limit of its tests"];
}

/** The perf limit against the longest perf file's measured seconds, as messages. */
function perfLimitProblems(projects) {
  const { testMinutes, timesSeconds } = projects.perfLimit;
  const [file, seconds] = projects.perf.map((f) => [f, projects.seconds[f] ?? 0]).sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  if (testMinutes * 60 >= timesSeconds * seconds) return [];
  return [
    `e2e/projects.json: perfLimit.testMinutes of ${testMinutes} is under ${timesSeconds} times the ${seconds} s that e2e/${file} takes on CI` +
      ` (${Math.ceil((timesSeconds * seconds) / 60)} minutes). Split the spec or make it cheaper. Raising testMinutes, and perf.yml's job with it, is the last resort.`,
  ];
}

/** Vitest's shortest allowed test limit, in ms: a limit under it holds a test's speed on a slow runner. */
const VITEST_MIN_MS = 60_000;

/** A Vitest config with no `testTimeout`, or one under a minute, as messages. */
function vitestProblems(path, source) {
  const found = /\btestTimeout:\s*([\d_]+)/.exec(source)?.[1];
  const ms = found === undefined ? null : Number(found.replaceAll("_", ""));
  if (ms !== null && ms >= VITEST_MIN_MS) return [];
  return [
    `${path}: ${ms === null ? "no testTimeout, so tests get Vitest's default of 5 s" : `testTimeout of ${ms} ms`}.` +
      ` Set testTimeout to ${VITEST_MIN_MS} or more: the limit stops a test that hangs, and a slow CI runner takes twice as long as a fast one.`,
  ];
}

/** The check fires on what it is meant to catch, or this script would pass on anything. */
function selfTest() {
  const cases = [
    ["test.setTimeout(1_200_000);", 35, 1],
    ["test.setTimeout(700_000);", 35, 0],
    ["const LONG = 20 * 60_000;\ntest.setTimeout(LONG);", 35, 1],
    ["  test.setTimeout(RUN_TIMEOUT);", 35, 1],
    ["test.setTimeout(0);", 35, 1],
    ["test.slow();", 1, 1],
    ["test.setTimeout(300_000);\n  test.slow();", 35, 1],
    ["testInfo.slow(isWebGpu);", 1, 1],
    ["test.describe.configure({ mode: \"serial\",\n  timeout: 5_000 });", 35, 1],
    ["test.describe.configure({ mode: \"serial\" });", 35, 0],
    ["// test.setTimeout(9_000_000);", 35, 0],
  ];
  for (const [source, minutes, expected] of cases) {
    const got = violations("x.spec.ts", source, 60_000, minutes, "a job").length;
    if (got !== expected) throw new Error(`check-e2e-timeouts self-test: ${JSON.stringify(source)} in ${minutes} minutes gave ${got} problems, not ${expected}`);
  }
  const fail = (what) => {
    throw new Error(`check-e2e-timeouts self-test: ${what}`);
  };
  // One attempt may take half of its job.
  if (violations("x.spec.ts", "test.setTimeout(2_400_000);", 60_000, 90, "a job", 1).length !== 0) fail("40 minutes of a 90 minute job with no retry was refused");
  if (violations("x.spec.ts", "test.setTimeout(2_400_000);", 60_000, 70, "a job", 1).length !== 1) fail("40 minutes of a 70 minute job with no retry passed");
  if (ownPerfLimits("x.spec.ts", "const x = 1;", 2_400_000).length !== 0) fail("a perf spec with no limit of its own was refused");
  if (ownPerfLimits("x.spec.ts", "test.setTimeout(900_000);", 2_400_000).length !== 1) fail("a perf spec with a limit of its own passed");
  if (ownPerfLimits("x.spec.ts", "  test.slow();", 2_400_000).length !== 1) fail("a perf spec with test.slow() passed");
  const perfProject = (line) => `    {\n      name: "perf",\n      retries: 0,\n${line}      use: {},\n    },\n    {\n      name: "evidence",\n      timeout: projectFiles.perfLimit.testMinutes * 60_000,\n    },\n`;
  if (perfConfigProblems(perfProject("      timeout: projectFiles.perfLimit.testMinutes * 60_000,\n")).length !== 0) fail("a perf project with the limit was refused");
  if (perfConfigProblems(perfProject("")).length !== 1) fail("a perf project without the limit passed");
  if (perfConfigProblems(perfProject("      timeout: 900_000,\n")).length !== 1) fail("a perf project with another limit passed");
  const limit = (testMinutes, seconds) => perfLimitProblems({ perfLimit: { testMinutes, timesSeconds: 2.5 }, perf: ["a.spec.ts", "b.spec.ts"], seconds: { "a.spec.ts": 60, "b.spec.ts": seconds } }).length;
  if (limit(40, 960) !== 0) fail("a perf limit of 2.5 times its longest file was refused");
  if (limit(40, 961) !== 1) fail("a perf limit under 2.5 times its longest file passed");
  if (vitestProblems("vitest.config.ts", "test: { testTimeout: 60_000 }").length !== 0) fail("a Vitest limit of a minute was refused");
  if (vitestProblems("vitest.config.ts", "test: { testTimeout: 5_000 }").length !== 1) fail("a Vitest limit of 5 s passed");
  if (vitestProblems("vitest.config.ts", "test: {}").length !== 1) fail("a Vitest config with no limit passed");
  const runner = (limit, minutes, plan = null) => ({ id: "w", project: "walkthrough", limit, minutes, plan });
  if (limitProblems(runner(68, 80), 1, 1_560_000).length !== 0) fail("a limit of 68 minutes for a 26 minute test in an 80 minute job was refused");
  if (limitProblems(runner(53, 80), 1, 1_560_000).length !== 1) fail("a limit under two attempts of its longest test passed");
  if (limitProblems(runner(78, 80), 1, 1_560_000).length !== 1) fail("a limit two minutes under its job passed");
  if (limitProblems(runner(75, 78, 21), 4, 1_560_000).length !== 0) fail("a packed runner whose limit holds its plan and two attempts was refused");
  if (limitProblems(runner(68, 80, 21), 4, 1_560_000).length !== 1) fail("a packed runner whose limit leaves out its plan passed");
  if (limitProblems(runner(75, 78), 4, 1_560_000).length !== 1) fail("a runner of four spec files with no plan passed");
  const wired = "jobs:\n  e2e:\n    timeout-minutes: ${{ matrix.timeout }}\n        include: ${{ fromJSON(needs.changes.outputs.runners) }}\n  check:\n";
  const deployWired = "jobs:\n  walkthrough:\n    timeout-minutes: ${{ matrix.timeout }}\n        include: ${{ fromJSON(needs.build.outputs.walkthroughs) }}\n  report:\n";
  if (workflowProblems(wired, deployWired).length !== 0) fail("workflows that take their runners from ci-plan.mjs were refused");
  if (workflowProblems(wired.replace("matrix.timeout", "matrix.timeout || 35"), deployWired).length !== 1) fail("an e2e job with a limit of its own passed");
  if (workflowProblems(wired, deployWired.replace("fromJSON(needs.build.outputs.walkthroughs)", "fromJSON('[]')")).length !== 1) fail("a deploy matrix of its own passed");
}

function main() {
  selfTest();
  const projects = JSON.parse(read("e2e/projects.json"));
  const defaultMs = configTimeoutMs(read("playwright.config.ts"));
  const perf = perfMinutes(read(".github/workflows/perf.yml"));
  // The nightly project's files run in nightly.yml's zone-tool-task-budget job (issue #790).
  const nightlyMinutes = Number(/\n {2}zone-tool-task-budget:[\s\S]*?\n {4}timeout-minutes: (\d+)/.exec(read(".github/workflows/nightly.yml"))?.[1]);
  if (!nightlyMinutes) throw new Error("nightly.yml's zone-tool-task-budget job has no `timeout-minutes: N`");
  const walkthrough = new RegExp(projects.walkthrough);
  const projectOf = (file) =>
    projects.nightly.includes(file) ? "nightly" : projects.perf.includes(file) ? "perf" : projects.evidence.includes(file) ? "evidence" : walkthrough.test(file) ? "walkthrough" : projects.roads.includes(file) ? "roads" : "chromium";
  const problems = [
    ...workflowProblems(read(".github/workflows/ci.yml"), read(".github/workflows/deploy.yml"), read(".github/workflows/nightly.yml")),
    ...perfLimitProblems(projects),
    ...perfConfigProblems(read("playwright.config.ts")),
  ];

  // Every runner of scripts/ci-plan.mjs: on main, on a pull request and in
  // deploy.yml. A walkthrough runner's spec files are those of the tests it
  // names, which its -g must select and nothing else.
  const listed = walkthroughTests();
  const runners = [];
  const seen = new Set();
  for (const [where, list] of [["", mainRunners()], ["", pullRequestRunners()], ["deploy ", deployRunners()], ["nightly ", nightlyRunners()]]) {
    for (const r of list) {
      const id = `${where}${r.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const specs = new Set();
      if (r.project === "walkthrough") {
        const grep = new RegExp(r.grep, "i");
        const picked = listed.filter((t) => grep.test(t.title)).map((t) => t.title);
        for (const title of r.tests) {
          const test = listed.find((t) => t.title === title);
          if (test) specs.add(test.file);
          else problems.push(`scripts/ci-plan.mjs: e2e runner ${id} names the test "${title}", which Playwright does not list`);
        }
        if (picked.join("\n") !== [...r.tests].sort().join("\n")) problems.push(`scripts/ci-plan.mjs: e2e runner ${id}'s -g "${r.grep}" selects ${picked.join(", ") || "nothing"}, not ${r.tests.join(", ")}`);
      }
      runners.push({ id, project: r.project, minutes: r.timeout, files: r.files ?? null, limit: r.limit ?? null, plan: r.plan ?? null, specs });
    }
  }
  // Every walkthrough test runs on main or at night (issue #749).
  const onMain = [...mainRunners(), ...nightlyRunners()];
  for (const t of listed) {
    if (!onMain.some((r) => r.tests?.includes(t.title))) problems.push(`e2e/${t.file}: no runner on main or at night runs "${t.title}". Give it a runner in MAIN_WALKTHROUGH_RUNNERS in scripts/ci-plan.mjs.`);
  }
  /** Whether a runner runs the file. */
  const runs = (runner, file) => runner.project === projectOf(file) && (runner.project !== "walkthrough" || runner.specs.has(file));

  const perfMs = perfLimitMs(projects);
  // The perf project does not retry, so its one limit may take half of its job.
  if (perfMs > (perf * 60_000) / (attemptsOf("perf") + 1)) {
    problems.push(`e2e/projects.json: perfLimit.testMinutes of ${perfMs / 60_000} is over half of the ${perf} minutes of perf.yml's e2e job`);
  }
  for (const pkg of readdirSync(new URL("packages/", root))) {
    for (const name of readdirSync(new URL(`packages/${pkg}/`, root)).filter((f) => /^vitest(\.\w+)?\.config\.ts$/.test(f))) {
      problems.push(...vitestProblems(`packages/${pkg}/${name}`, read(`packages/${pkg}/${name}`)));
    }
  }
  if (defaultMs > (Math.min(...runners.map((r) => r.minutes), perf) * 60_000) / 3) {
    problems.push(`playwright.config.ts: the default timeout of ${defaultMs / 1000} s is over a third of the shortest e2e job`);
  }
  const files = readdirSync(new URL("e2e/", root)).filter((f) => f.endsWith(".spec.ts")).sort();
  const sources = new Map(files.map((f) => [f, read(`e2e/${f}`)]));
  for (const [file, source] of sources) {
    const project = projectOf(file);
    const jobs =
      project === "perf" || project === "evidence"
        ? [{ id: "perf.yml e2e", minutes: perf }]
        : project === "nightly"
          ? [{ id: "nightly.yml zone-tool-task-budget", minutes: nightlyMinutes }]
          : runners.filter((r) => runs(r, file));
    if (jobs.length === 0) {
      problems.push(`e2e/${file}: no CI job runs it`);
      continue;
    }
    const minutes = Math.min(...jobs.map((j) => j.minutes));
    const names = jobs.length > 3 ? `${jobs[0]?.id} and the other ${jobs[0]?.id.replace(/-\d+$/, "")} runners` : jobs.map((j) => j.id).join(", ");
    if (project === "perf") problems.push(...ownPerfLimits(`e2e/${file}`, source, perfMs));
    else problems.push(...violations(`e2e/${file}`, source, defaultMs, minutes, names, attemptsOf(project)));
  }

  for (const r of runners) {
    if (r.files !== null) continue;
    const longest = Math.max(defaultMs, ...[...sources].filter(([f]) => runs(r, f)).flatMap(([, s]) => timeouts(s, defaultMs).map((t) => t.ms ?? 0)));
    problems.push(...limitProblems(r, r.specs.size, longest).map((p) => `scripts/ci-plan.mjs: ${p}`));
  }

  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error("Lower the test's limit, split the file, or change the runner's limit. See issues #228 and #319.");
    process.exit(1);
  }
  console.log(`check-e2e-timeouts: ${files.length} spec files, every test limit within its share of its job, and no limit that holds a test's speed.`);
}

main();
