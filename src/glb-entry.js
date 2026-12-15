// Bundled into extension/glb.js (npm run build:glb) so the content script can
// use three's GLTFExporter without the page's three.js being importable.
import { Mesh, Scene } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

// The meshes come from the page's own three.js copy, which this bundle never
// sees; the exporter only needs their duck-typed geometry/material/texture
// fields. Each mesh is re-parented under a fresh scene with its world matrix
// baked in, so the file holds the model as displayed. glTF is Y-up like
// three.js, so no axis conversion is needed.
export function meshesToGlb(meshes) {
  const scene = new Scene();
  for (const source of meshes) {
    const mesh = new Mesh(source.geometry, source.material);
    mesh.name = source.name || '';
    mesh.matrixAutoUpdate = false;
    mesh.matrix.fromArray(source.matrixWorld.elements);
    scene.add(mesh);
  }
  return new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: false });
}
