import { M0_PAGE, m0Walkthrough, test, VARIANTS } from "./m0-walkthrough";

// The M0 walkthrough on WebGPU, where the browser has an adapter. e2e/m0-walkthrough.ts has the walkthrough. Each backend has a spec
// file of its own, so each runs in a browser of its own (issue #772).

test.use({ ...M0_PAGE, m0Backend: "webgpu" });
// Four page loads with the whole map, two of them throttled, on a machine
// that may have no GPU.
test.setTimeout(300_000);

m0Walkthrough(VARIANTS.webgpu);
