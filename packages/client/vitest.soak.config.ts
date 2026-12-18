import { defineConfig } from "vitest/config";

// The soak run in soak/, kept out of `pnpm test`. See soak/soak.soak.ts.
export default defineConfig({
  test: {
    include: ["soak/**/*.soak.ts"],
    environment: "node",
    // 2.5 times the soak on the development container, an Intel Xeon at
    // 2.1 GHz: 781 s, of which the replay is 289 s (#918). It was 2.5 times
    // 428 s when the replay's jobs moved to a job worker of their own (#478),
    // but the soak has grown since, and at 18 minutes the slowest runners
    // reached the limit while still replaying. It stops a soak that hangs and
    // holds no speed, as CONTRIBUTING.md asks of a test. The hour's hook in
    // soak.soak.ts takes the same, and the soak job in
    // .github/workflows/ci.yml room for it.
    testTimeout: 1_950_000,
    // Expose gc so the heap readings at start and end follow a full GC.
    execArgv: ["--expose-gc"],
  },
});
