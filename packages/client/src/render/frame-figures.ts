// What CI can count about a frame (M5.5-01, #654): render passes, full-screen
// passes, render target memory, draw calls and triangles, read from the
// renderer after a frame. A frame time drawn in software says little about
// a GPU, so the look lab records these instead, for each camera and preset,
// and later look issues hold them against budgets.
//
// three.js 0.187 draws every pass through the renderer's `_renderScene`: the
// scene, each shadow map, a full-screen quad of post-processing and the
// output pass that converts the frame for the canvas. Its `setRenderTarget`
// names each target a pass draws into, except its own frame buffer target,
// which a pass to the canvas draws into first and `_getFrameBufferTarget`
// returns. Both are watched on the renderer itself while a frame is counted,
// and only then.

import type { RenderTarget, Texture, WebGPURenderer } from "three/webgpu";
import {
  ByteType,
  FloatType,
  HalfFloatType,
  IntType,
  RGFormat,
  RedFormat,
  ShortType,
  UnsignedByteType,
  UnsignedInt248Type,
  UnsignedIntType,
  UnsignedShortType,
} from "three/webgpu";

export interface FrameFigures {
  /** Passes drawn in the frame: the scene, each shadow map, each full-screen quad and the output pass. */
  passes: number;
  /** Of those, the ones that draw a quad over the whole target: post-processing and the output pass. */
  fullScreenPasses: number;
  /** Bytes of the render targets the frame drew into, multisampled ones at each sample. The canvas's own buffer is not counted. */
  renderTargetBytes: number;
  drawCalls: number;
  triangles: number;
}

/** Bytes a texel of `texture` takes, from its format and type: RGBA unless it says fewer channels. */
export function texelBytes(texture: Pick<Texture, "format" | "type">): number {
  const type = texture.type;
  const perChannel =
    type === FloatType || type === IntType || type === UnsignedIntType ? 4 : type === HalfFloatType || type === ShortType || type === UnsignedShortType ? 2 : type === ByteType || type === UnsignedByteType ? 1 : 4;
  // Depth and depth-stencil textures are one channel; a packed depth-stencil is four bytes.
  if (type === UnsignedInt248Type) return 4;
  const depth = (texture as { isDepthTexture?: boolean }).isDepthTexture === true;
  const channels = depth || texture.format === RedFormat ? 1 : texture.format === RGFormat ? 2 : 4;
  return channels * perChannel;
}

/** Bytes `target` holds: each of its textures and its depth texture, at its samples when multisampled. */
export function renderTargetBytes(target: Pick<RenderTarget, "width" | "height" | "depth" | "samples" | "textures" | "depthTexture">): number {
  const texels = target.width * target.height * Math.max(1, target.depth);
  const samples = Math.max(1, target.samples);
  let bytes = 0;
  for (const texture of target.textures) bytes += texels * texelBytes(texture) * samples;
  if (target.depthTexture) bytes += texels * texelBytes(target.depthTexture) * samples;
  return bytes;
}

type Watched = WebGPURenderer & {
  _renderScene?: (scene: { isQuadMesh?: boolean }, camera: unknown, useFrameBufferTarget?: boolean) => unknown;
  _renderTarget?: RenderTarget | null;
  _getFrameBufferTarget?: () => RenderTarget | null;
};

/** Counts frames of `renderer`: `begin` before a frame is drawn, `end` after it, which returns what it drew. */
export function watchFrameFigures(renderer: WebGPURenderer): { begin(): void; end(): FrameFigures } {
  const watched = renderer as Watched;
  let counting = false;
  let passes = 0;
  let fullScreen = 0;
  const targets = new Set<RenderTarget>();
  const renderScene = watched._renderScene;
  if (typeof renderScene === "function") {
    watched._renderScene = function (this: Watched, scene, camera, useFrameBufferTarget = true) {
      const out = renderScene.call(this, scene, camera, useFrameBufferTarget);
      if (counting) {
        passes++;
        if (scene.isQuadMesh === true) fullScreen++;
        // A pass to the canvas draws into the renderer's own frame buffer target, the largest of all, which no
        // setRenderTarget names: three.js picks it inside _renderScene when the output needs converting.
        if (useFrameBufferTarget && (this._renderTarget ?? null) === null) {
          const target = this._getFrameBufferTarget?.call(this) ?? null;
          if (target) targets.add(target);
        }
      }
      return out;
    };
  }
  const setRenderTarget = renderer.setRenderTarget.bind(renderer);
  renderer.setRenderTarget = (target, ...rest) => {
    if (counting && target) targets.add(target);
    return setRenderTarget(target, ...rest);
  };
  return {
    begin() {
      counting = true;
      passes = 0;
      fullScreen = 0;
      targets.clear();
    },
    end() {
      counting = false;
      let bytes = 0;
      for (const target of targets) bytes += renderTargetBytes(target);
      return { passes, fullScreenPasses: fullScreen, renderTargetBytes: bytes, drawCalls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles };
    },
  };
}
