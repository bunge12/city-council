// On-demand Chromium capture (#853). Keep this separate from the old heap
// budgets in measure.ts: no page instrumentation or polling during a run.
import type { CDPSession, Page } from "@playwright/test";

declare const window: {
  cityCouncil: {
    view: Promise<{
      renderer: { info: { memory: Record<string, number> } };
      frameFigures(): Promise<{ renderTargetBytes: number }>;
    }>;
    renderStatus(): { backend: string } | null;
  };
  performance: { measureUserAgentSpecificMemory?(): Promise<{ bytes: number }> };
};

type Usage = { usedSize?: number; backingStorageSize?: number };
function heap(usage: Usage) {
  return { jsHeapBytes: usage.usedSize ?? null, backingStorageBytes: usage.backingStorageSize ?? null };
}

const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: false };
type Child = { sessionId: string; targetInfo: { type: string; url: string } };
type Message = { id?: number; method?: string; result?: Usage; params?: Child & { message: string } };

// Each worker can create its own workers. CDP only attaches one level at a
// time. Route requests down the session path and unwrap replies in reverse.
async function workerHeaps(cdp: CDPSession) {
  const workers = new Map<string, { url: string; path: string[] }>();
  const replies = new Map<number, (usage?: Usage) => void>();
  const add = (parent: string[], child: Child) => {
    if (child.targetInfo.type === "worker") {
      workers.set(child.sessionId, { url: child.targetInfo.url, path: [...parent, child.sessionId] });
    }
  };
  cdp.on("Target.attachedToTarget", (child) => add([], child));
  cdp.on("Target.receivedMessageFromTarget", ({ sessionId, message }) => {
    const path = [sessionId];
    let msg = JSON.parse(message) as Message;
    while (msg.method === "Target.receivedMessageFromTarget" && msg.params) {
      path.push(msg.params.sessionId);
      msg = JSON.parse(msg.params.message) as Message;
    }
    if (msg.method === "Target.attachedToTarget" && msg.params) add(path, msg.params);
    if (msg.id !== undefined) replies.get(msg.id)?.(msg.result);
  });

  let id = 0;
  function ask([sessionId, ...children]: string[], method: string, params = {}) {
    if (!sessionId) throw new Error("missing CDP session");
    const request = ++id;
    let message = JSON.stringify({ id: request, method, params });
    for (const child of children.reverse()) {
      message = JSON.stringify({ id: ++id, method: "Target.sendMessageToTarget", params: { sessionId: child, message } });
    }
    return new Promise<Usage | undefined>((resolve) => {
      const done = (usage?: Usage) => {
        clearTimeout(timer);
        replies.delete(request);
        resolve(usage);
      };
      const timer = setTimeout(done, 10_000);
      replies.set(request, done);
      void cdp.send("Target.sendMessageToTarget", { sessionId, message }).catch(() => done());
    });
  }

  await cdp.send("Target.setAutoAttach", attach);
  const readings = [];
  // Map iteration visits the children added by each setAutoAttach call.
  for (const { path, url } of workers.values()) {
    const childrenAttached = !!(await ask(path, "Target.setAutoAttach", attach));
    const usage = await ask(path, "Runtime.getHeapUsage");
    readings.push({ script: url.split("/").pop()?.split("?")[0], childrenAttached, ...heap(usage ?? {}) });
  }
  return readings;
}

/** Capture after settling the scene. Samples are sequential, without forcing GC. */
export async function captureMemory(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const workers = await workerHeaps(cdp);
    const pageHeap = heap(await cdp.send("Runtime.getHeapUsage"));
    const graphics = await page.evaluate(async () => {
      const view = await window.cityCouncil.view;
      const frame = await view.frameFigures();
      const m = view.renderer.info.memory;
      return {
        backend: window.cityCouncil.renderStatus()?.backend ?? null,
        estimates: {
          geometries: m.geometries ?? null,
          vertexBytes: m.attributesSize ?? null,
          indexBytes: m.indexAttributesSize ?? null,
          textures: m.textures ?? null,
          textureBytes: m.texturesSize ?? null,
          activeFrameTargetBytes: frame.renderTargetBytes,
        },
        browserBytes: (await window.performance.measureUserAgentSpecificMemory?.().catch(() => null))?.bytes ?? null,
      };
    });
    return {
      page: pageHeap, workers, ...graphics,
      notes: [
        "Null means unavailable. Workers list attached targets only. A false childrenAttached means descendants may be missing.",
        "V8 backing storage counts buffers once across views and includes external strings. Do not sum isolates with shared storage.",
        "Browser memory can include workers and page. Three.js texture estimates overlap frame targets. Neither measures resident GPU memory.",
      ],
    };
  } finally {
    await cdp.detach();
  }
}
