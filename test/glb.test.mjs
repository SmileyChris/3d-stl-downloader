import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { meshesToGlb } from '../src/glb-entry.js';

// GLTFExporter reads its blob back with FileReader, which Node lacks.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => { this.result = result; this.onloadend?.(); });
  }
};

function parse(buffer) {
  const dv = new DataView(buffer);
  assert.equal(dv.getUint32(0, true), 0x46546c67); // 'glTF'
  const jsonLength = dv.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
}

test('exports page-three meshes with vertex colours, material and world transform', async () => {
  // `THREE` here stands in for the page's own copy, separate from the bundle's.
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const colors = new Float32Array(geometry.attributes.position.count * 3).fill(0.5);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, name: 'skin' }));
  mesh.name = 'model';
  mesh.position.set(1, 2, 3);
  mesh.updateWorldMatrix(true, false);

  const json = parse(await meshesToGlb([mesh]));
  assert.equal(json.meshes.length, 1);
  assert.ok('COLOR_0' in json.meshes[0].primitives[0].attributes);
  assert.equal(json.materials[0].name, 'skin');
  const node = json.nodes.find((n) => n.mesh !== undefined);
  assert.deepEqual(node.matrix.slice(12, 15), [1, 2, 3]);
});

test('glb.js bundle exposes the exporter on window', () => {
  const window = {};
  new Function('window', readFileSync(new URL('../extension/glb.js', import.meta.url), 'utf8'))(window);
  assert.equal(typeof window.__tripoGlb.meshesToGlb, 'function');
});
