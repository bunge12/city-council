// Map pins (#619): a ball on a downward cone, its tip on the point it marks.
// The car panel puts one over the car it shows and one over each end of its
// trip. Drawn through the terrain and the buildings, so a pin is never
// hidden, and scaled each frame to stay the same size on screen. Nothing
// here reads or writes state.

import { ConeGeometry, Group, Mesh, MeshBasicNodeMaterial, SphereGeometry, type PerspectiveCamera, type Scene } from "three/webgpu";
import { MAP_PINS } from "./config";
import { hazeLess } from "./sky";

/** One pin: where its tip is and its colour, sRGB hex. */
export interface MapPin {
  x: number;
  y: number;
  z: number;
  colour: number;
}

export interface MapPinLayer {
  /** Shows `pins`, sized for `camera` over a viewport `viewportHeight` CSS pixels tall. Call every frame the pins or the camera may have moved. */
  show(pins: readonly MapPin[], camera: PerspectiveCamera, viewportHeight: number): void;
  dispose(): void;
}

/** Metres tall a pin `heightPx` pixels tall stands at `distance` metres from a camera with vertical field of view `fovDegrees`, over a viewport `viewportHeight` pixels tall. */
export function pinMetres(distance: number, fovDegrees: number, viewportHeight: number, heightPx: number = MAP_PINS.heightPx): number {
  const visible = 2 * distance * Math.tan((fovDegrees * Math.PI) / 360);
  return viewportHeight > 0 ? (visible * heightPx) / viewportHeight : 0;
}

export function createMapPinLayer(scene: Scene): MapPinLayer {
  // A pin one metre tall, its tip at the origin: a cone up to the ball's middle, the ball, and a white dot in it.
  const cone = new ConeGeometry(0.17, 0.62, 16, 1).rotateX(Math.PI).translate(0, 0.31, 0);
  const ball = new SphereGeometry(0.24, 20, 12).translate(0, 0.76, 0);
  const dot = new SphereGeometry(0.1, 12, 8).translate(0, 0.76, 0);
  const dotMaterial = new MeshBasicNodeMaterial({ color: MAP_PINS.dot, transparent: true, opacity: 1, depthTest: false, depthWrite: false });
  hazeLess(dotMaterial);
  const materials = new Map<number, MeshBasicNodeMaterial>();
  const material = (colour: number): MeshBasicNodeMaterial => {
    let m = materials.get(colour);
    if (!m) {
      m = new MeshBasicNodeMaterial({ color: colour, transparent: true, opacity: 1, depthTest: false, depthWrite: false });
      hazeLess(m);
      materials.set(colour, m);
    }
    return m;
  };
  const group = new Group();
  group.name = "map pins";
  scene.add(group);
  const pins: { g: Group; body: Mesh; head: Mesh; centre: Mesh }[] = [];

  const make = () => {
    const g = new Group();
    const body = new Mesh(cone, dotMaterial);
    const head = new Mesh(ball, dotMaterial);
    const centre = new Mesh(dot, dotMaterial);
    // Drawn through the scene, so they go by order, set in `show`: over everything else, the dot over its
    // ball. Their materials are transparent, though opaque, so they are drawn after the route line and the water.
    for (const m of [body, head, centre]) m.frustumCulled = false;
    g.add(body, head, centre);
    group.add(g);
    return { g, body, head, centre };
  };
  /** The pins shown, nearest the camera last, so a nearer pin is drawn over one behind it. */
  const order: number[] = [];

  return {
    show(shown, camera, viewportHeight) {
      while (pins.length < shown.length) pins.push(make());
      const c = camera.position;
      const far = (k: number) => {
        const p = shown[k];
        return p ? Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) : 0;
      };
      order.length = 0;
      for (let k = 0; k < shown.length; k++) order.push(k);
      order.sort((a, b) => far(b) - far(a));
      // Each pin's ball and cone, then its dot, before the next pin's: the farthest first.
      order.forEach((k, rank) => {
        const pin = pins[k];
        if (!pin) return;
        pin.body.renderOrder = 20 + 2 * rank;
        pin.head.renderOrder = 20 + 2 * rank;
        pin.centre.renderOrder = 21 + 2 * rank;
      });
      pins.forEach(({ g, body, head }, k) => {
        const p = shown[k];
        g.visible = p !== undefined;
        if (!p) return;
        const m = material(p.colour);
        body.material = m;
        head.material = m;
        g.position.set(p.x, p.y, p.z);
        g.scale.setScalar(pinMetres(Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z), camera.fov, viewportHeight));
      });
    },
    dispose() {
      scene.remove(group);
      cone.dispose();
      ball.dispose();
      dot.dispose();
      dotMaterial.dispose();
      for (const m of materials.values()) m.dispose();
    },
  };
}
