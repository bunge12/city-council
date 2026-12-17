# Four-sample overlay comparisons

Both builds use a 400 × 250 canvas, the same frozen clock, graphics preset and camera. Open the stills at original size. The motion rows contain four consecutive camera positions at 0.45 m intervals. The animated PNGs play in sync side by side, with the original on the left.

## WebGL 2

![Before and after camera pan](webgl2.apng)

| View | Before | After | Mean largest RGB channel change out of 255 | Pixels changing by more than six levels out of 100,000 |
|---|---|---|---:|---:|
| balanced-pan0.45 | [PNG](before-webgl2-balanced-pan0.45.png) | [PNG](after-webgl2-balanced-pan0.45.png) | 0.300 | 7 |
| balanced-pan0.9 | [PNG](before-webgl2-balanced-pan0.9.png) | [PNG](after-webgl2-balanced-pan0.9.png) | 0.304 | 2 |
| balanced-pan1.35 | [PNG](before-webgl2-balanced-pan1.35.png) | [PNG](after-webgl2-balanced-pan1.35.png) | 0.304 | 3 |
| balanced-still | [PNG](before-webgl2-balanced-still.png) | [PNG](after-webgl2-balanced-still.png) | 0.301 | 8 |
| balanced-tool | [PNG](before-webgl2-balanced-tool.png) | [PNG](after-webgl2-balanced-tool.png) | 0.347 | 67 |
| balanced-traffic | [PNG](before-webgl2-balanced-traffic.png) | [PNG](after-webgl2-balanced-traffic.png) | 0.302 | 14 |
| high-still | [PNG](before-webgl2-high-still.png) | [PNG](after-webgl2-high-still.png) | 0.300 | 9 |
| high-tool | [PNG](before-webgl2-high-tool.png) | [PNG](after-webgl2-high-tool.png) | 0.346 | 67 |
| high-traffic | [PNG](before-webgl2-high-traffic.png) | [PNG](after-webgl2-high-traffic.png) | 0.301 | 15 |

## WebGPU

![Before and after camera pan](webgpu.apng)

| View | Before | After | Mean largest RGB channel change out of 255 | Pixels changing by more than six levels out of 100,000 |
|---|---|---|---:|---:|
| balanced-pan0.45 | [PNG](before-webgpu-balanced-pan0.45.png) | [PNG](after-webgpu-balanced-pan0.45.png) | 0.290 | 6 |
| balanced-pan0.9 | [PNG](before-webgpu-balanced-pan0.9.png) | [PNG](after-webgpu-balanced-pan0.9.png) | 0.291 | 5 |
| balanced-pan1.35 | [PNG](before-webgpu-balanced-pan1.35.png) | [PNG](after-webgpu-balanced-pan1.35.png) | 0.291 | 1 |
| balanced-still | [PNG](before-webgpu-balanced-still.png) | [PNG](after-webgpu-balanced-still.png) | 0.294 | 4 |
| balanced-tool | [PNG](before-webgpu-balanced-tool.png) | [PNG](after-webgpu-balanced-tool.png) | 0.341 | 91 |
| balanced-traffic | [PNG](before-webgpu-balanced-traffic.png) | [PNG](after-webgpu-balanced-traffic.png) | 0.294 | 11 |
| high-still | [PNG](before-webgpu-high-still.png) | [PNG](after-webgpu-high-still.png) | 0.289 | 4 |
| high-tool | [PNG](before-webgpu-high-tool.png) | [PNG](after-webgpu-high-tool.png) | 0.336 | 95 |
| high-traffic | [PNG](before-webgpu-high-traffic.png) | [PNG](after-webgpu-high-traffic.png) | 0.289 | 11 |

## Wire and transparency test on WebGL 2

The production renderer has no wire model. This separate test draws three sagging wires and a blue band with the game’s ungraded overlay material at 65% opacity. Shadows are off for this fixture only.

![Before and after camera pan](wire.apng)

| View | Before | After | Mean largest RGB channel change out of 255 | Pixels changing by more than six levels out of 100,000 |
|---|---|---|---:|---:|
| balanced-wire0.45 | [PNG](beforewire-webgl2-balanced-wire0.45.png) | [PNG](afterwire-webgl2-balanced-wire0.45.png) | 0.082 | 0 |
| balanced-wire0.9 | [PNG](beforewire-webgl2-balanced-wire0.9.png) | [PNG](afterwire-webgl2-balanced-wire0.9.png) | 0.083 | 0 |
| balanced-wire0 | [PNG](beforewire-webgl2-balanced-wire0.png) | [PNG](afterwire-webgl2-balanced-wire0.png) | 0.082 | 0 |
| balanced-wire1.35 | [PNG](beforewire-webgl2-balanced-wire1.35.png) | [PNG](afterwire-webgl2-balanced-wire1.35.png) | 0.081 | 0 |

## Traffic town measurements

| Backend | Preset | Active target bytes before → after | Passes / full screen | Median frame gap in ms before → after |
|---|---|---:|---:|---:|
| webgl2 | balanced | 96,159,656 → 94,559,656 | 5 / 2 | 7,916 → 8,783 |
| webgl2 | high | 138,982,584 → 137,382,584 | 18 / 14 | 10,433 → 9,166 |
| webgpu | balanced | 96,159,656 → 94,559,656 | 5 / 2 | 33 → 17 |
| webgpu | high | 139,382,584 → 137,782,584 | 24 / 20 | 17 → 83 |

Active targets use the frame counter from #853. The three animation frame intervals per checkpoint are submission timings on shared software rendering. WebGPU can queue frames. These are not completed GPU frame times. Each preset and backend matched all 54 pairs of road and building picks.
