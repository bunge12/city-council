import { describe, expect, it } from "vitest";
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, Scene } from "three/webgpu";
import { casterSignature, mixSignature } from "../src/render/frame-signature";
import { SHADOW_THICKNESS } from "../src/render/shadow-cascades";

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
      ["a caster said how thick it is", (s) => (s.caster.userData[SHADOW_THICKNESS] = 0.4)],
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
});
