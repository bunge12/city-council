# Pixel budgets for the city view

Playwright on Chromium 153, WebGL 2, Low, production builds, same starting camera and frozen motion clock. Open the PNGs to compare full-resolution drawing buffers. At 1280 × 720 and 1920 × 1080 at 1× the files match byte for byte. Above the cap, terrain and distant trees show less fine detail.

| CSS viewport | DPR | Before | After |
|---|---:|---|---|
| 1280 × 720 | 1 | [1280 × 720](before-low-1280-1.png) | [1280 × 720](after-low-1280-1.png) |
| 1920 × 1080 | 1 | [1920 × 1080](before-low-1920-1.png) | [1920 × 1080](after-low-1920-1.png) |
| 1920 × 1080 | 1.5 | [2880 × 1620](before-low-1920-1.5.png) | [1920 × 1080](after-low-1920-1.5.png) |
| 2560 × 1440 | 1 | [2560 × 1440](before-low-2560-1.png) | [1920 × 1080](after-low-2560-1.png) |
| 2560 × 1440 | 1.5 | [3840 × 2160](before-low-2560-1.5.png) | [1920 × 1080](after-low-2560-1.5.png) |
| 3840 × 2160 | 1 | [3840 × 2160](before-low-3840-1.png) | [1920 × 1080](after-low-3840-1.png) |
| 3840 × 2160 | 1.5 | [5760 × 3240](before-low-3840-1.5.png) | [1920 × 1080](after-low-3840-1.5.png) |

## Road tool

The browser rendered this page at 2400 × 1350 physical pixels (1600 × 900 CSS at 1.5×). The city uses 1920 × 1080. The street endpoint lands at the pointer at (990, 520) CSS pixels. The cost label, toolbar and panels stay at browser resolution.

![536 m street preview with zoning cells and cost](road-full.png)

## Measurements

| CSS viewport | DPR | Buffer before → after | Frame target bytes before → after | Median frame gap, ms before → after |
|---|---:|---|---:|---:|
| 1280 × 720 | 1 | 1280 × 720 → 1280 × 720 | 29,491,200 → 29,491,200 | 1,317 → 1,283 |
| 1920 × 1080 | 1 | 1920 × 1080 → 1920 × 1080 | 66,355,200 → 66,355,200 | 1,850 → 1,767 |
| 1920 × 1080 | 1.5 | 2880 × 1620 → 1920 × 1080 | 149,299,200 → 66,355,200 | 3,350 → 2,283 |
| 2560 × 1440 | 1 | 2560 × 1440 → 1920 × 1080 | 117,964,800 → 66,355,200 | 2,583 → 2,700 |
| 2560 × 1440 | 1.5 | 3840 × 2160 → 1920 × 1080 | 265,420,800 → 66,355,200 | 10,866 → 2,633 |
| 3840 × 2160 | 1 | 3840 × 2160 → 1920 × 1080 | 265,420,800 → 66,355,200 | 10,933 → 2,350 |
| 3840 × 2160 | 1.5 | 5760 × 3240 → 1920 × 1080 | 597,196,800 → 66,355,200 | 25,199 → 2,017 |

Active target estimates come from view.frameFigures(). The median uses three requestAnimationFrame intervals per case. Software rendering in a shared four-core container, with 720p and 1080p rechecked sequentially. These timings cannot estimate hardware FPS.
