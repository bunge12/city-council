# Memory regression checks (#858)

The [PRD](PRD.md) aims for about 500 MB for the whole tab at 500k. Existing 1080p frame target budgets cover render passes. Neither is a limit on the counters below. These checks guard two reproducible allocations from the [load investigation](memory-baseline.md) and [camera session](memory-session.md). No existing threshold changes.

## Unit checks

Run `pnpm --filter @city-council/sim test scale-city-50k scale-city-200k scale-city-500k save-memory -t "save buffers"` and `pnpm --filter @city-council/client test terrain-memory`. The regular CI test shards reuse the scale cities they already generate. Each package writes its own `test-results/*-memory*.json` with all samples and limits in bytes. A failure prints the same breakdown.

| Allocation on a5c7d64 | Peak bytes | Limit | Growth after warmup |
| --- | ---: | ---: | ---: |
| Empty save, seed 1 | 38,812 | 40 KiB | 0 B |
| 50k save | 91,456,702 | 92 MiB | 0 B |
| 200k save | 98,368,046 | 99 MiB | 0 B |
| 500k save | 106,703,918 | 107 MiB | 0 B |
| Terrain, seed 1 | 8,999,508 | 9 MiB | 0 B |

Save limits allow 5% above baseline rounded up to whole MiB (KiB for empty). Terrain rounds up to 9 MiB (4.9% headroom). Identical repeats allow zero additional retained bytes. Review changes to fixture content or buffer ownership before revising a limit.

- Save the same state three times. At each completed serialization count unique typed array backing stores across live state, capture, snapshot and spare pool buffers. Use the largest sum for peak and compare pool capacity against the first capture for growth. This excludes JS objects, transient serializer scratch and other workers.
- Sample terrain at open and after three Low camera tours (300 → 1500 → 8400 → 300 m). Count vertex and shared index buffers across all chunks, including hidden levels. Compare each repeat with the warmed tour. This isolates camera selection from viewport size, GPU uploads and shadow passes.
- Negative controls on a local copy added a Uint8 attribute to one mesh after warmup. 65,536 bytes failed growth while below the peak limit. 1,048,576 bytes raised peak to 10,048,084 and failed the peak check. Both additions were removed.

## Browser observations

With the production preview from [the session instructions](memory-session.md), run each fixture separately. For example, run `MEMORY_RESIDENTS=500000 WIDTH=320 HEIGHT=200 node --experimental-strip-types scripts/memory-session.mjs webgl2`. Use 0, 50000, 200000 or 500000. This mode pauses a fresh city or scale file, samples renderer RSS from navigation, and records three settled Low tours at a fixed tick in the session JSONL. Require the final `complete` row.

Production a5c7d64, Chromium 153, Linux software WebGL 2, Low, DPR 1. One run per row. All figures in MiB. RSS is the largest renderer sampled every second and at checkpoints. Page backing and active frame targets come from [memory capture](memory-capture.md).

| Residents | Viewport | Peak RSS | Final RSS | Page backing, warm → repeat 1 → repeat 2 | Frame targets |
| ---: | --- | ---: | ---: | --- | ---: |
| 0 | 320 × 200 | 320.9 | 319.5 | 45.9 → 41.3 → 43.6 | 2.0 |
| 50,030 | 320 × 200 | 1,082.3 | 1,081.5 | 373.6 → 382.5 → 387.9 | 2.0 |
| 200,115 | 320 × 200 | 1,263.9 | 1,104.0 | 416.3 → 443.9 → 470.2 | 2.0 |
| 500,306 | 320 × 200 | 1,386.6 | 1,204.7 | 451.9 → 490.4 → 528.0 | 2.0 |
| 500,306 | 1280 × 720 | 1,368.6 | 1,170.5 | 450.5 → 490.1 → 481.8 | 28.1 |

Browser-wide memory was unavailable (null). RSS is Linux-only and excludes the separate GPU process. Resident GPU bytes are unknown. These counters overlap and must stay separate. The two 500k runs overlapped on the same host. GC, scheduling and sampling can change peaks. The 500k page backing increase at 320 × 200 merits investigation, but these three samples cannot establish a leak. The [original run](memory-baseline.md) used a running city and a different route, so these numbers cannot measure savings against it.
