// Mouse and keyboard input for the camera rig, and the cursor marker on the
// ground under the pointer. No touch input in v1.
//
// Mouse: left drag pans (the ground under the cursor follows it), right or
// middle drag orbits, wheel zooms towards the cursor, a left click picks the
// ground and a right click without a drag is reported too, so a tool can
// use it to cancel, and so is a double click, which ends a continuous road.
// While a tool that drags is on (the bulldozer and upgrade, issue M1-13), a left
// drag goes to that tool instead of panning, and the keys still pan. Shift
// and a left drag orbit, unless the tool takes Shift drags too: the
// bulldozer and upgrade do since issue 86, where Shift takes whole roads,
// and the right drag orbits there. Keyboard: WASD or arrows pan, Q and E turn,
// Page Up and Page Down tilt (issue 116; R is the road tool), + and - zoom
// on the screen centre.
//
// While the page holds the target, as it does on a followed car (#619), the
// wheel and + and - zoom on the target instead, so the car stays in the
// middle, and turning and tilting go round it as always. Only a pan moves
// the camera off it: `panned` counts the pans the player made.

import { Mesh, MeshBasicNodeMaterial, RingGeometry, type Scene } from "three/webgpu";
import { CAMERA_SPEEDS, CLICK_SLOP, CURSOR_MARKER_SCALE } from "./config";
import type { GroundHit } from "./pick";
import type { CameraRig } from "./rig";

export interface CameraControls {
  /** Advances keyboard movement by `seconds` and moves the cursor marker. Call once per frame. */
  update(seconds: number): void;
  /** The ground under the pointer as of the last update, or null. */
  cursor(): GroundHit | null;
  /** The pointer over the canvas in CSS pixels, or null when it is elsewhere. */
  pointer(): { x: number; y: number } | null;
  /** Whether Alt is held: the road tool draws free-hand while it is. */
  altHeld(): boolean;
  /** Whether Shift is held: the bulldozer and upgrade take whole roads while it is. */
  shiftHeld(): boolean;
  /**
   * Called with the ground point of each click, or null for a click on sky.
   * A press that ends a drag is not a click.
   */
  onPick(listener: (hit: GroundHit | null) => void): void;
  /** Called for each right click that did not orbit the camera. */
  onRightClick(listener: () => void): void;
  /** Called for a double click whose second press was a click, after both clicks have been picked. */
  onDoubleClick(listener: () => void): void;
  /** Pans the player made, by drag or key, since the page opened: a followed car is let go when it changes (#619). */
  panned(): number;
  /** While `held()` is true, zooming keeps the target where it is rather than the ground under the cursor (#619). */
  holdTarget(held: (() => boolean) | null): void;
  /** Hands left drags to a tool while `handler.active()` is true, or back to panning with null. */
  setToolDrag(handler: ToolDragHandler | null): void;
  dispose(): void;
}

/**
 * A tool that takes left drags. A press that does not move past the click
 * slop stays a click and goes to `onPick` as usual; one that does starts a
 * drag here instead of panning.
 */
export interface ToolDragHandler {
  /** Whether a left press now starts a tool drag. Asked at each press. */
  active(): boolean;
  /** Whether a left press with Shift held does too, rather than orbiting. Asked at each press. */
  takesShift?(): boolean;
  /** The press moved past the click slop. */
  start(): void;
  /** The pointer moved from `from` to `to`, CSS pixels over the canvas. The first call starts at the press. */
  move(from: { x: number; y: number }, to: { x: number; y: number }): void;
  /** The button came up: the drag is done. */
  end(): void;
  /** The drag was cut off, by a lost pointer or a lost window. */
  cancel(): void;
}

type Drag = { kind: "pan" | "orbit" | "tool"; button: number; startX: number; startY: number; lastX: number; lastY: number; moved: boolean };

const KEYS: Record<string, string> = {
  KeyW: "forward",
  ArrowUp: "forward",
  KeyS: "back",
  ArrowDown: "back",
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
  KeyQ: "turnLeft",
  KeyE: "turnRight",
  PageUp: "tiltUp",
  PageDown: "tiltDown",
  Equal: "zoomIn",
  NumpadAdd: "zoomIn",
  Minus: "zoomOut",
  NumpadSubtract: "zoomOut",
};

export function createCameraControls(canvas: HTMLCanvasElement, rig: CameraRig, scene: Scene): CameraControls {
  const held = new Set<string>();
  const pickListeners: ((hit: GroundHit | null) => void)[] = [];
  const rightClickListeners: (() => void)[] = [];
  const doubleClickListeners: (() => void)[] = [];
  /** The last left release was a click, not the end of a drag. */
  let lastWasClick = false;
  let drag: Drag | null = null;
  /** Pointer position over the canvas, in CSS pixels, or null when it is elsewhere. */
  let pointer: { x: number; y: number } | null = null;
  let cursorHit: GroundHit | null = null;
  let alt = false;
  let shift = false;
  let toolDrag: ToolDragHandler | null = null;
  let pans = 0;
  let targetHeld: (() => boolean) | null = null;
  /** Zooms by `factor` at screen point (sx, sy), or on the target while the page holds it. */
  const zoomBy = (factor: number, sx: number, sy: number): void => {
    if (targetHeld?.()) rig.zoom(factor);
    else rig.zoomAt(factor, sx, sy);
  };

  const marker = new Mesh(
    new RingGeometry(0.55, 1, 32).rotateX(-Math.PI / 2),
    new MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false }),
  );
  marker.name = "cursor marker";
  // Drawn last and through the terrain, so a slope cannot hide it.
  marker.renderOrder = 10;
  marker.visible = false;
  scene.add(marker);

  function local(e: MouseEvent): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    const p = local(e);
    shift = e.shiftKey;
    const left = e.button === 0 && (!e.shiftKey || toolDrag?.takesShift?.() === true);
    const kind = left ? (toolDrag?.active() ? "tool" : "pan") : e.button === 0 || e.button === 1 || e.button === 2 ? "orbit" : null;
    if (!kind) return;
    e.preventDefault();
    // The default would have moved focus to the map. Without it a button
    // pressed before, such as Grid, keeps focus and takes Enter and Space
    // for itself (#332). A field keeps focus, so its value can be retyped
    // between drags.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== canvas && !isField(focused)) focused.blur();
    canvas.setPointerCapture(e.pointerId);
    drag = { kind, button: e.button, startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, moved: false };
    if (kind === "pan") rig.grab(p.x, p.y);
  }

  function onPointerMove(e: PointerEvent): void {
    const p = local(e);
    pointer = p;
    alt = e.altKey;
    shift = e.shiftKey;
    if (!drag) return;
    const wasMoving = drag.moved;
    if (Math.abs(p.x - drag.startX) > CLICK_SLOP || Math.abs(p.y - drag.startY) > CLICK_SLOP) drag.moved = true;
    if (drag.kind === "tool") {
      if (drag.moved && !wasMoving) {
        toolDrag?.start();
        toolDrag?.move({ x: drag.startX, y: drag.startY }, p);
      } else if (drag.moved) {
        toolDrag?.move({ x: drag.lastX, y: drag.lastY }, p);
      }
    } else if (drag.moved) {
      if (drag.kind === "pan") {
        rig.dragTo(p.x, p.y);
        pans++;
      }
      else rig.orbit(-(p.x - drag.lastX) * CAMERA_SPEEDS.dragYaw, (p.y - drag.lastY) * CAMERA_SPEEDS.dragPitch);
    }
    drag.lastX = p.x;
    drag.lastY = p.y;
  }

  function onPointerUp(e: PointerEvent): void {
    alt = e.altKey;
    if (!drag) return;
    const released = e.type === "pointerup";
    const wasClick = released && (drag.kind === "pan" || drag.kind === "tool") && !drag.moved;
    if (drag.kind === "tool" && drag.moved) {
      if (released) toolDrag?.end();
      else toolDrag?.cancel();
    }
    const wasRightClick = released && drag.kind === "orbit" && drag.button === 2 && !drag.moved;
    if (released && drag.button === 0) lastWasClick = wasClick;
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (wasClick) {
      const p = local(e);
      const hit = rig.pickGround(p.x, p.y);
      for (const l of pickListeners) l(hit);
    }
    if (wasRightClick) for (const l of rightClickListeners) l();
  }

  function onPointerLeave(): void {
    if (!drag) pointer = null;
  }

  function onWheel(e: WheelEvent): void {
    e.preventDefault();
    // Lines and pages to pixels, roughly, so every mouse zooms at a similar pace.
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const p = local(e);
    zoomBy(Math.exp(e.deltaY * scale * CAMERA_SPEEDS.wheelZoom), p.x, p.y);
  }

  function isField(el: HTMLElement): boolean {
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
  }

  /**
   * The key goes to the field it was typed in. A number field, such as the
   * grid's block sizes, keeps focus through a drag on the map, but takes no
   * letters, so W A S D, Q and E still move the camera from it. Its arrows,
   * Page Up, Page Down, + and - stay with it, to step or sign its value.
   */
  function typing(e: KeyboardEvent): boolean {
    const el = e.target as HTMLElement | null;
    if (!el || !isField(el)) return false;
    return !(el instanceof HTMLInputElement && el.type === "number" && e.code.startsWith("Key"));
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === "Shift") shift = true;
    if (e.key === "Alt") {
      alt = true;
      // Otherwise some browsers move focus to their menu bar on release.
      e.preventDefault();
      return;
    }
    const action = KEYS[e.code];
    if (!action || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    held.add(action);
    e.preventDefault();
  }

  function onKeyUp(e: KeyboardEvent): void {
    if (e.key === "Shift") shift = false;
    if (e.key === "Alt") {
      alt = false;
      e.preventDefault();
      return;
    }
    const action = KEYS[e.code];
    if (action) held.delete(action);
  }

  function onBlur(): void {
    held.clear();
    alt = false;
    shift = false;
    if (drag?.kind === "tool") {
      if (drag.moved) toolDrag?.cancel();
      drag = null;
    }
  }

  const noMenu = (e: Event) => e.preventDefault();
  // The browser sends this after the second click's pointerup, so both
  // clicks have already been picked.
  const onDblClick = () => {
    if (lastWasClick) for (const l of doubleClickListeners) l();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("contextmenu", noMenu);
  canvas.addEventListener("dblclick", onDblClick);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);

  function update(seconds: number): void {
    // A long frame (a background tab) should not fling the camera.
    const dt = Math.min(seconds, 0.1);
    if (held.size > 0 && dt > 0) {
      const has = (a: string) => (held.has(a) ? 1 : 0);
      const fwd = has("forward") - has("back");
      const side = has("right") - has("left");
      if (fwd !== 0 || side !== 0) {
        // Forward is away from the camera, along the ground.
        const step = rig.pose.distance * CAMERA_SPEEDS.keyPan * dt;
        const { yaw } = rig.pose;
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        rig.pan((fx * fwd - fz * side) * step, (fz * fwd + fx * side) * step);
        pans++;
      }
      const turn = has("turnRight") - has("turnLeft");
      const tilt = has("tiltUp") - has("tiltDown");
      if (turn !== 0 || tilt !== 0) rig.orbit(turn * CAMERA_SPEEDS.keyYaw * dt, tilt * CAMERA_SPEEDS.keyPitch * dt);
      const zoom = has("zoomOut") - has("zoomIn");
      if (zoom !== 0) {
        zoomBy(Math.exp(zoom * CAMERA_SPEEDS.keyZoom * dt), canvas.clientWidth / 2, canvas.clientHeight / 2);
      }
    }

    // The camera may have moved under a still pointer, so pick every frame.
    cursorHit = pointer ? rig.pickGround(pointer.x, pointer.y) : null;
    if (cursorHit) {
      marker.position.set(cursorHit.x, cursorHit.y, cursorHit.z);
      marker.scale.setScalar(cursorHit.distance * CURSOR_MARKER_SCALE);
      marker.updateMatrix();
      marker.visible = true;
    } else {
      marker.visible = false;
    }
  }

  return {
    update,
    cursor: () => cursorHit,
    pointer: () => pointer,
    altHeld: () => alt,
    shiftHeld: () => shift,
    onPick: (l) => pickListeners.push(l),
    onRightClick: (l) => rightClickListeners.push(l),
    onDoubleClick: (l) => doubleClickListeners.push(l),
    panned: () => pans,
    holdTarget(held) {
      targetHeld = held;
    },
    setToolDrag(handler) {
      toolDrag = handler;
    },
    dispose() {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", noMenu);
      canvas.removeEventListener("dblclick", onDblClick);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      scene.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();
    },
  };
}
