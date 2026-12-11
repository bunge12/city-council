import { describe, expect, it } from "vitest";
import { BoxGeometry, BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, OrthographicCamera, PerspectiveCamera, Scene } from "three/webgpu";
import { casterSignature, findCasters, frameSignature, mixSignature } from "../src/render/frame-signature";
import { SHADOW_THICKNESS, SHADOW_UNFADED } from "../src/render/shadow-cascades";

// The shadow casters' signature: the lighting draws a shadow map again only
// when it changes or the map's cascade moved (shadow-cascades.ts).

describe("the shadow casters' signature", () => {
  function scene() {
    const root = new Scene();
    const material = new MeshBasicNodeMaterial();
    const geometry = new BoxGeometry(1, 1, 1);
    const caster = new Mesh(geometry, material);
    caster.castShadow = true;
    const group = new Group();
    group.add(caster);
    const instanced = new InstancedMesh(geometry, material, 4);
    instanced.castShadow = true;
    instanced.count = 2;
    // A car or an overlay: shown, but casting no shadow.
    const other = new Mesh(geometry, material);
    const others = new InstancedMesh(geometry, material, 4);
    root.add(group, instanced, other, others);
    return { root, caster, group, instanced, other, others, material, geometry };
  }

  it("holds while nothing changes", () => {
    const s = scene();
    expect(casterSignature(s.root)).toBe(casterSignature(s.root));
  });

  it("changes with each thing that changes what a caster draws into a shadow map", () => {
    const changes: [string, (s: ReturnType<typeof scene>) => void][] = [
      ["a caster moved", (s) => s.caster.position.set(5, 0, 0)],
      ["its parent moved", (s) => s.group.position.set(0, 3, 0)],
      ["a caster was hidden", (s) => (s.caster.visible = false)],
      ["its parent was hidden", (s) => (s.group.visible = false)],
      ["a caster was added", (s) => s.group.add(Object.assign(new Mesh(s.geometry, s.material), { castShadow: true }))],
      ["a caster was removed", (s) => s.group.remove(s.caster)],
      ["a mesh began to cast", (s) => (s.other.castShadow = true)],
      ["a caster stopped casting", (s) => (s.caster.castShadow = false)],
      ["a buffer was rewritten", (s) => (s.geometry.getAttribute("position").needsUpdate = true)],
      ["the draw range changed", (s) => s.geometry.setDrawRange(0, 6)],
      ["new geometry", (s) => (s.caster.geometry = new BoxGeometry(2, 2, 2))],
      ["a material was marked for upload", (s) => (s.material.needsUpdate = true)],
      ["an instance count changed", (s) => (s.instanced.count = 3)],
      ["an instance was placed", (s) => {
        s.instanced.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, 0));
        s.instanced.instanceMatrix.needsUpdate = true;
      }],
      ["a fade stepped", (s) => (s.caster.userData["fade"] = 0.5)],
      ["a group's fades stepped", (s) => (s.caster.userData["fades"] = new Float32Array([1, 0.25]))],
      ["a caster changed layers", (s) => s.caster.layers.set(2)],
    ];
    for (const [what, change] of changes) {
      const s = scene();
      const before = casterSignature(s.root);
      change(s);
      expect(casterSignature(s.root), what).not.toBe(before);
    }
  });

  it("takes in a value mixed into it, such as the construction tick, and holds for the same value", () => {
    const s = scene();
    const base = casterSignature(s.root);
    expect(mixSignature(base, 41.5)).not.toBe(base);
    expect(mixSignature(base, 41.5)).not.toBe(mixSignature(base, 41.6));
    expect(mixSignature(base, 41.5)).toBe(mixSignature(base, 41.5));
  });

  it("does not change with what casts no shadow, such as the cars moving", () => {
    const changes: [string, (s: ReturnType<typeof scene>) => void][] = [
      ["a mesh that casts none moved", (s) => s.other.position.set(5, 0, 0)],
      ["one was hidden", (s) => (s.other.visible = false)],
      ["one was added", (s) => s.root.add(new Mesh(s.geometry, s.material))],
      ["a car drove", (s) => {
        s.others.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, 0));
        s.others.instanceMatrix.needsUpdate = true;
        s.others.count = 3;
      }],
    ];
    for (const [what, change] of changes) {
      const s = scene();
      const before = casterSignature(s.root);
      change(s);
      expect(casterSignature(s.root), what).toBe(before);
    }
  });

  it("leaves out a caster thinner than the map's texels (#741)", () => {
    const s = scene();
    s.caster.userData[SHADOW_THICKNESS] = 0.4;
    const sign = (texel: number) => findCasters(s.root).signature(null, texel);
    const before = [sign(0.08), sign(0.3), sign(1.2)];
    expect(before[0]).toBe(casterSignature(s.root));
    s.caster.position.set(5, 0, 0);
    expect(sign(0.08)).not.toBe(before[0]);
    expect(sign(0.3)).not.toBe(before[1]);
    expect(sign(1.2)).toBe(before[2]);
    s.instanced.count = 3;
    expect(sign(1.2)).not.toBe(before[2]);
  });

  it("leaves out a caster outside the map's box, as three culls it (#741)", () => {
    const s = scene();
    // A sun overhead whose map covers 20 m around the origin.
    const sun = new OrthographicCamera(-10, 10, 10, -10, 0.5, 100);
    sun.position.set(0, 50, 0);
    sun.lookAt(0, 0, 0);
    sun.updateMatrixWorld();
    const far = new Mesh(s.geometry, s.material);
    far.castShadow = true;
    far.position.set(100, 0, 0);
    s.root.add(far);
    const before = findCasters(s.root).signature(sun, 0);
    const all = casterSignature(s.root);
    far.position.set(200, 0, 0);
    far.visible = false;
    expect(findCasters(s.root).signature(sun, 0)).toBe(before);
    expect(casterSignature(s.root)).not.toBe(all);
    far.visible = true;
    far.position.set(5, 0, 0);
    expect(findCasters(s.root).signature(sun, 0)).not.toBe(before);
    // Three draws a shadow with the main camera's layers, so a caster on another layer still counts.
    const moved = findCasters(s.root).signature(sun, 0);
    far.layers.set(3);
    expect(findCasters(s.root).signature(sun, 0)).not.toBe(moved);
    // One three does not cull counts wherever it stands.
    far.layers.set(0);
    far.frustumCulled = false;
    far.position.set(100, 0, 0);
    const kept = findCasters(s.root).signature(sun, 0);
    far.position.set(200, 0, 0);
    expect(findCasters(s.root).signature(sun, 0)).not.toBe(kept);
  });

  it("does not change with a fade of a caster drawn whole in the shadow pass, though the frame's does (#741)", () => {
    const s = scene();
    const fades = new BufferAttribute(new Float32Array(4), 1);
    s.geometry.setAttribute("buildingFade", fades);
    s.caster.userData[SHADOW_UNFADED] = ["buildingFade"];
    s.instanced.userData[SHADOW_UNFADED] = ["buildingFade"];
    const before = casterSignature(s.root);
    const camera = new PerspectiveCamera();
    const frame = frameSignature(s.root, camera);
    fades.needsUpdate = true;
    s.caster.userData["fade"] = 0.5;
    s.instanced.userData["fades"] = new Float32Array([1, 0.25]);
    expect(casterSignature(s.root)).toBe(before);
    expect(frameSignature(s.root, camera)).not.toBe(frame);
    s.geometry.getAttribute("position").needsUpdate = true;
    expect(casterSignature(s.root)).not.toBe(before);
  });
});
