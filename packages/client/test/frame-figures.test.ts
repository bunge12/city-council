import { describe, expect, it } from "vitest";
import { DepthTexture, FloatType, HalfFloatType, RGBAFormat, RGFormat, RedFormat, RenderTarget, UnsignedByteType, UnsignedInt248Type } from "three/webgpu";
import { renderTargetBytes, texelBytes } from "../src/render/frame-figures";

describe("render target memory (M5.5-01)", () => {
  it("counts a texel's bytes from its format and type", () => {
    expect(texelBytes({ format: RGBAFormat, type: UnsignedByteType })).toBe(4);
    expect(texelBytes({ format: RGBAFormat, type: HalfFloatType })).toBe(8);
    expect(texelBytes({ format: RGBAFormat, type: FloatType })).toBe(16);
    expect(texelBytes({ format: RedFormat, type: FloatType })).toBe(4);
    expect(texelBytes({ format: RGFormat, type: UnsignedByteType })).toBe(2);
    expect(texelBytes({ format: RGBAFormat, type: UnsignedInt248Type })).toBe(4);
  });

  it("adds a target's colour and depth, at each sample", () => {
    const target = new RenderTarget(100, 50, { type: HalfFloatType });
    expect(renderTargetBytes(target)).toBe(100 * 50 * 8);
    target.depthTexture = new DepthTexture(100, 50, FloatType);
    expect(renderTargetBytes(target)).toBe(100 * 50 * (8 + 4));
    const msaa = new RenderTarget(100, 50, { samples: 4 });
    expect(renderTargetBytes(msaa)).toBe(100 * 50 * 4 * 4);
  });
});
