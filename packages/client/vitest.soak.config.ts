import { defineConfig } from "vitest/config";

// The soak run in soak/, kept out of `pnpm test`. See soak/soak.soak.ts.
export default defineConfig({
  test: {
    include: ["soak/**/*.soak.ts"],
    environment: "node",
    // 2.5 times the soak on the development container, an Intel Xeon at
    // 2.3 GHz: 428 s since the daily assignment runs in its hour and its
    // replay's jobs in a job worker of their own (#478), as CONTRIBUTING.md
    // asks of a test. It stops a soak that hangs and holds no speed. The
    // hour's hook in soak.soak.ts takes the same, and the soak job in
    // .github/workflows/ci.yml room for it.
    testTimeout: 1_080_000,
    // Expose gc so the heap readings at start and end follow a full GC.
    execArgv: ["--expose-gc"],
  },
});
