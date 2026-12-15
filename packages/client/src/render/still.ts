import { Group } from "three/webgpu";

/**
 * A group that stays where it is made, at the origin: a layer's root, or a
 * chunk's meshes. three.js composes the matrix of every object that may
 * move again each frame, and then works out the world matrix of everything
 * under it again too, whether or not anything moved. A layer's meshes stand
 * still already (`matrixAutoUpdate` off); under a group that does not, each
 * was still multiplied out every frame, some eight thousand objects on a
 * city. Whatever is added to it keeps its own matrix.
 */
export function stillGroup(): Group {
  const g = new Group();
  g.matrixAutoUpdate = false;
  return g;
}
