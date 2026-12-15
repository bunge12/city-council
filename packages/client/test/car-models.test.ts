// The cars' models with paint and glass (M5.5-10): a lofted body, glasshouse, lamps and wheels, whose faces all
// face out, so the paint is lit on the side the camera sees.
import { describe, expect, it } from "vitest";
import { CARS } from "../src/render/config";
import { CAR_PART, paintedCarGeometry } from "../src/render/car-meshes";

describe("painted car models", () => {
  for (const model of CARS.models) {
    describe(model.name, () => {
      const g = paintedCarGeometry(model);
      const pos = g.getAttribute("position");
      const nor = g.getAttribute("normal");
      const part = g.getAttribute("carPart");

      it("stays within the model's size, on the ground", () => {
        g.computeBoundingBox();
        const box = g.boundingBox;
        expect(box).not.toBeNull();
        if (!box) return;
        // Bumpers stand a few centimetres proud of the body's ends, and the wheel arches and wheels of its sides.
        expect(box.max.x - box.min.x).toBeLessThanOrEqual(model.length + 0.12);
        expect(box.max.z - box.min.z).toBeLessThanOrEqual(model.width + 0.02);
        expect(box.max.y).toBeLessThanOrEqual(model.height + 0.001);
        expect(box.min.y).toBeCloseTo(0, 3);
      });

      it("has every part, and no more triangles than the most cars can afford", () => {
        const parts = new Set<number>();
        for (let k = 0; k < part.count; k++) parts.add(part.getX(k));
        expect([...parts].sort()).toEqual(Object.values(CAR_PART).sort());
        expect(pos.count / 3).toBeLessThanOrEqual(360);
      });

      it("keeps the glass inside the body's shoulder where they meet", () => {
        let lowestGlass = Infinity;
        for (let k = 0; k < pos.count; k++) if (part.getX(k) === CAR_PART.glass) lowestGlass = Math.min(lowestGlass, pos.getY(k));
        let glass = 0;
        let paint = 0;
        for (let k = 0; k < pos.count; k++) {
          const y = pos.getY(k);
          if (part.getX(k) === CAR_PART.glass && y < lowestGlass + 0.03) glass = Math.max(glass, Math.abs(pos.getZ(k)));
          if (part.getX(k) === CAR_PART.paint && Math.abs(y - lowestGlass) < 0.06) paint = Math.max(paint, Math.abs(pos.getZ(k)));
        }
        expect(glass).toBeLessThanOrEqual(paint);
      });

      it("faces every painted face and every pane of glass away from the car's middle", () => {
        // The middle of the car, low in the body: every paint and glass face but one facing down looks away from it.
        const mid = [0, model.height * 0.3, 0];
        for (let t = 0; t < pos.count; t += 3) {
          const p = part.getX(t);
          if (p !== CAR_PART.paint && p !== CAR_PART.glass) continue;
          const c = [0, 1, 2].map((a) => (pos.getComponent(t, a) + pos.getComponent(t + 1, a) + pos.getComponent(t + 2, a)) / 3);
          const n = [nor.getX(t), nor.getY(t), nor.getZ(t)];
          expect(Number.isFinite(n[0] ?? NaN)).toBe(true);
          if (n[1] !== undefined && n[1] < -0.5) continue;
          const away = n.reduce((s, v, a) => s + v * ((c[a] ?? 0) - (mid[a] ?? 0)), 0);
          expect(away, `triangle ${t / 3} of ${model.name}`).toBeGreaterThan(0);
        }
      });
    });
  }
});
