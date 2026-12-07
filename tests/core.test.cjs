'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Player, orderedClips } = require('../src/player.cjs');
const { validateGLB } = require('../src/glb-guard.cjs');

function player() {
  return new Player([{ name: 'Jab', duration: 1 }, { name: 'Cross', duration: 2 }, { name: 'Hook', duration: 3 }]);
}

function triangleDocument() {
  return {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 42 }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR', min: [0], max: [2] }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0
  };
}

// Small in-memory binary fixture; includes the original two BIN padding bytes.
function glb(document = triangleDocument(), options = {}) {
  const json = Buffer.from(options.json ?? JSON.stringify(document), 'utf8');
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binLength = options.binLength ?? Math.ceil(document.buffers[0].byteLength / 4) * 4;
  const bytes = Buffer.alloc(12 + 8 + jsonLength + 8 + binLength);
  bytes.writeUInt32LE(0x46546c67, 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.writeUInt32LE(0x4e4f534a, 16);
  bytes.fill(0x20, 20, 20 + jsonLength);
  json.copy(bytes, 20);
  const binHeader = 20 + jsonLength;
  bytes.writeUInt32LE(binLength, binHeader);
  bytes.writeUInt32LE(0x004e4942, binHeader + 4);
  if (binLength >= 42) {
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, i) => bytes.writeFloatLE(value, binHeader + 8 + i * 4));
    [0, 1, 2].forEach((value, i) => bytes.writeUInt16LE(value, binHeader + 8 + 36 + i * 2));
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function rejected(change, pattern) {
  const document = triangleDocument();
  change(document);
  assert.throws(() => validateGLB(glb(document)), pattern);
}

// Player tests do not sample a renderer or require animation assets.
test('clip ordering prefers the four names and retains stable source order', () => {
  const names = ['Idle', 'Hook', 'Cross', 'Jab', 'FrontKick', 'Other', 'Jab'];
  const clips = names.map((name, i) => ({ name, duration: 1, source: i }));
  assert.deepEqual(orderedClips(clips).map((clip) => clip.source), [3, 6, 2, 1, 4, 0, 5]);
  assert.deepEqual(clips.map((clip) => clip.name), names);
  assert.equal(orderedClips([{ name: 'cross' }, { name: 'JAB' }])[0].name, 'JAB');
});

test('Player initial state and detached plain snapshots', () => {
  const p = player();
  const state = p.snapshot();
  assert.deepEqual(state, { index: 0, time: 0, playing: false, loop: true, sequence: false, speed: 1, duration: 1, name: 'Jab' });
  assert.equal(Object.getPrototypeOf(state), Object.prototype);
  state.time = 99;
  assert.equal(p.time, 0);
});

test('select uses the supplied list order, resets time and defaults to play', () => {
  const p = new Player([{ name: 'Hook', duration: 3 }, { name: 'Jab', duration: 1 }]);
  p.seek(2);
  p.select(0);
  assert.equal(p.time, 0);
  assert.equal(p.playing, true);
  p.select(1, false);
  assert.equal(p.index, 1);
  assert.equal(p.playing, false);
  assert.throws(() => p.select(-1), /index/);
  assert.throws(() => p.select(2), /index/);
  assert.throws(() => p.select(0.5), /index/);
});

test('single once stops at the exact endpoint and reports pose changes only', () => {
  const p = player();
  p.loop = false;
  p.select(0);
  assert.equal(p.advance(1), true);
  assert.equal(p.time, 1);
  assert.equal(p.playing, false);
  assert.equal(p.advance(3), false);
  p.toggle();
  assert.equal(p.advance(1), false);
  assert.equal(p.time, 1);
  assert.equal(p.playing, false);
});

test('single loop wraps exactly and across multiple cycles', () => {
  const p = player();
  p.select(0);
  assert.equal(p.advance(1), false);
  assert.equal(p.time, 0);
  assert.equal(p.advance(3.25), true);
  assert.equal(p.time, 0.25);
  assert.equal(p.playing, true);
});

test('speed is inclusive, finite, numeric and applied only to advance', () => {
  const p = player();
  p.setSpeed(0.25);
  p.select(0);
  p.advance(1);
  assert.equal(p.time, 0.25);
  p.setSpeed(2);
  p.advance(0.25);
  assert.equal(p.time, 0.75);
  for (const bad of [0.249, 2.001, NaN, Infinity, '1', null]) assert.throws(() => p.setSpeed(bad), /speed/);
  assert.equal(p.speed, 2);
});

test('sequence traverses boundaries in list order and stops on the final endpoint', () => {
  const p = player();
  p.sequence = true;
  p.loop = false;
  p.select(0);
  p.advance(1);
  assert.deepEqual([p.index, p.time], [1, 0]);
  p.advance(2.5);
  assert.deepEqual([p.index, p.time], [2, 0.5]);
  p.advance(100);
  assert.deepEqual([p.index, p.time, p.playing], [2, 3, false]);
  assert.equal(p.advance(1), false);
});

test('sequence loop wraps the whole list, retaining overshoot', () => {
  const p = player();
  p.sequence = true;
  p.select(2);
  p.advance(3.5);
  assert.deepEqual([p.index, p.time], [0, 0.5]);
  assert.equal(p.advance(12), false);
  assert.deepEqual([p.index, p.time, p.playing], [0, 0.5, true]);
});

test('seek after end pauses, clamps and can resume from the requested pose', () => {
  const p = player();
  p.loop = false;
  p.select(0);
  p.advance(2);
  p.seek(0.25);
  assert.deepEqual([p.time, p.playing], [0.25, false]);
  p.toggle();
  p.advance(0.25);
  assert.equal(p.time, 0.5);
  p.seek(99);
  assert.deepEqual([p.time, p.playing], [1, false]);
  p.seek(-99);
  assert.equal(p.time, 0);
});

test('step clamps within the selected clip; restart resets time and pauses, not selection', () => {
  const p = player();
  p.select(1);
  p.step(99);
  assert.deepEqual([p.index, p.time, p.playing], [1, 2, false]);
  p.step(-0.25);
  assert.equal(p.time, 1.75);
  p.step(-99);
  assert.equal(p.time, 0);
  p.toggle();
  p.advance(0.5);
  p.restart();
  assert.deepEqual([p.index, p.time, p.playing], [1, 0, false]);
});

test('zero-duration metadata is filtered, input is copied, and empty lists are safe', () => {
  const source = [{ name: 'Zero', duration: 0 }, { name: 'Jab', duration: 1 }];
  const p = new Player(source);
  source[1].duration = 0;
  assert.equal(p.clips.length, 1);
  assert.equal(p.duration, 1);
  const empty = new Player([{ name: 'Zero', duration: 0 }]);
  assert.equal(empty.toggle(), false);
  assert.equal(empty.advance(100), false);
  empty.seek(1);
  empty.step(1);
  empty.restart();
  assert.deepEqual([empty.index, empty.time, empty.snapshot().name], [-1, 0, null]);
});

test('invalid durations and time inputs fail without accepting coercion', () => {
  for (const duration of [-1, 3600.1, Infinity, NaN, '1', null]) {
    assert.throws(() => new Player([{ name: 'Bad', duration }]), /duration/);
  }
  assert.equal(new Player([{ name: 'Long', duration: 3600 }]).duration, 3600);
  const p = player();
  for (const value of [NaN, Infinity, '1', null]) {
    assert.throws(() => p.advance(value), /dt/);
    assert.throws(() => p.seek(value), /time/);
    assert.throws(() => p.step(value), /deltaSeconds/);
  }
  assert.throws(() => p.advance(-1), /negative/);
  assert.equal(p.advance(0), false);
});

test('huge finite advances are bounded even if speed multiplication overflows', () => {
  const p = player();
  p.setSpeed(2);
  p.sequence = true;
  p.select(0);
  p.advance(Number.MAX_VALUE);
  assert.ok(Number.isFinite(p.time));
  assert.ok(p.time >= 0 && p.time < p.duration);
  p.loop = false;
  p.advance(Number.MAX_VALUE);
  assert.deepEqual([p.index, p.time, p.playing], [2, 3, false]);
  const tiny = new Player([{ name: 'Tiny', duration: Number.MIN_VALUE }]);
  tiny.setSpeed(2);
  tiny.toggle();
  tiny.advance(Number.MAX_VALUE);
  assert.equal(tiny.time, 0);
});

test('sequence speed, seek from final end and restart retain the current selection', () => {
  const p = player();
  p.sequence = true;
  p.loop = false;
  p.setSpeed(2);
  p.select(0);
  p.advance(1);
  assert.deepEqual([p.index, p.time], [1, 1]);
  p.advance(2);
  assert.deepEqual([p.index, p.time, p.playing], [2, 3, false]);
  p.seek(1);
  p.toggle();
  p.advance(0.5);
  assert.deepEqual([p.index, p.time], [2, 2]);
  p.restart();
  assert.deepEqual([p.index, p.time, p.playing], [2, 0, false]);
});

// Guard fixtures are synthetic and offline. These tests do not claim full glTF auditing.
test('valid binary GLB returns counts, parsed document, original bytes and names', () => {
  const document = triangleDocument();
  document.animations = [{ name: 'Jab' }, {}];
  const binary = glb(document);
  const result = validateGLB(binary);
  assert.deepEqual(result, { document, triangles: 1, vertices: 3, joints: 0, clipNames: ['Jab', 'Animation 2'], bytes: binary.byteLength });
  assert.equal(result.document.buffers[0].byteLength, 42);
});

test('ArrayBuffer only; reject malformed magic, version and declared file length', () => {
  assert.throws(() => validateGLB(new Uint8Array(glb())), /ArrayBuffer only/);
  assert.throws(() => validateGLB(Buffer.from(glb())), /ArrayBuffer only/);
  for (const [offset, value, message] of [[0, 0, /magic/], [4, 1, /version 2/], [8, 100, /header length/]]) {
    const binary = glb();
    new DataView(binary).setUint32(offset, value, true);
    assert.throws(() => validateGLB(binary), message);
  }
});

test('reject truncated, misaligned, wrongly ordered, missing or extra chunks', () => {
  assert.throws(() => validateGLB(new ArrayBuffer(12)), /truncated/);
  const misaligned = glb();
  new DataView(misaligned).setUint32(12, 1, true);
  assert.throws(() => validateGLB(misaligned), /aligned/);
  const overrun = glb();
  new DataView(overrun).setUint32(12, overrun.byteLength, true);
  assert.throws(() => validateGLB(overrun), /bounds/);
  const wrongType = glb();
  new DataView(wrongType).setUint32(16, 0x004e4942, true);
  assert.throws(() => validateGLB(wrongType), /expected JSON/);
  const valid = glb();
  const endJSON = 20 + new DataView(valid).getUint32(12, true);
  const noBIN = valid.slice(0, endJSON);
  new DataView(noBIN).setUint32(8, noBIN.byteLength, true);
  assert.throws(() => validateGLB(noBIN), /BIN.*truncated/);
  const extra = new ArrayBuffer(valid.byteLength + 8);
  new Uint8Array(extra).set(new Uint8Array(valid));
  new DataView(extra).setUint32(8, extra.byteLength, true);
  assert.throws(() => validateGLB(extra), /exactly JSON then BIN/);
});

test('reject invalid UTF-8, malformed JSON, non-object documents and non-finite JSON numbers', () => {
  assert.throws(() => validateGLB(glb(triangleDocument(), { json: '{' })), /valid UTF-8 JSON/);
  const utf8 = glb();
  new Uint8Array(utf8)[20] = 0xff;
  assert.throws(() => validateGLB(utf8), /valid UTF-8 JSON/);
  assert.throws(() => validateGLB(glb(triangleDocument(), { json: 'null' })), /document must be an object/);
  const document = triangleDocument();
  document.extras = { value: 'OVERFLOW' };
  const json = JSON.stringify(document).replace('"OVERFLOW"', '1e400');
  assert.throws(() => validateGLB(glb(document, { json })), /non-finite/);
});

test('reject external buffer, image, relative and nested URI references', () => {
  for (const uri of ['https://invalid.example/x.png', '//invalid.example/x.png', 'local.png', 'file:///tmp/x', 'blob:x']) {
    rejected((doc) => { doc.images = [{ uri }]; }, /external.*URIs/);
  }
  rejected((doc) => { doc.buffers[0].uri = 'data:application/octet-stream;base64,AAAA'; }, /buffer URIs/);
  rejected((doc) => { doc.extras = { nested: { uri: 'https://invalid.example/x' } }; }, /external.*URIs/);
});

test('accept embedded data:image and bufferView images; reject conflicting image sources', () => {
  const doc = triangleDocument();
  doc.images = [{ uri: 'data:image/png;base64,AA==' }, { bufferView: 0, mimeType: 'image/png' }];
  assert.equal(validateGLB(glb(doc)).vertices, 3);
  rejected((value) => { value.images = [{ uri: 'data:image/png;base64,AA==', bufferView: 0 }]; }, /exactly one/);
  rejected((value) => { value.images = [{ bufferView: 99, mimeType: 'image/png' }]; }, /reference.*range/);
  rejected((value) => { value.images = [{ bufferView: 0 }]; }, /mimeType/);
});

test('reject Draco, meshopt and KTX2 even when hidden or only optionally declared', () => {
  for (const extension of ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu']) {
    rejected((doc) => { doc.extensionsUsed = [extension]; }, /unavailable decoder/);
    rejected((doc) => { doc.extras = { nested: { extensions: { [extension]: {} } } }; }, /unavailable decoder/);
  }
  rejected((doc) => { doc.images = [{ uri: 'data:image/ktx2;base64,AA==' }]; }, /KTX2/);
  rejected((doc) => { doc.images = [{ bufferView: 0, mimeType: 'image/ktx2' }]; }, /KTX2/);
});

test('reject unknown required extensions, but permit unknown optional extensions', () => {
  rejected((doc) => { doc.extensionsRequired = ['VENDOR_unknown']; }, /unsupported required extension/);
  const doc = triangleDocument();
  doc.extensionsUsed = ['VENDOR_unknown', 'KHR_materials_unlit'];
  doc.extensionsRequired = ['KHR_materials_unlit'];
  assert.equal(validateGLB(glb(doc)).triangles, 1);
});

test('BIN padding is preserved but bufferViews cannot use padding as data', () => {
  assert.equal(validateGLB(glb()).document.buffers[0].byteLength, 42);
  rejected((doc) => { doc.bufferViews[1].byteLength = 8; }, /internal buffer bounds/);
  assert.throws(() => validateGLB(glb(triangleDocument(), { binLength: 40 })), /BIN length/);
  assert.throws(() => validateGLB(glb(triangleDocument(), { binLength: 48 })), /BIN length/);
});

test('validate accessor counts, references, alignment, stride and byte ranges', () => {
  rejected((doc) => { doc.accessors[0].count = 4; }, /bufferView bounds/);
  rejected((doc) => { doc.accessors[0].count = 900001; }, /accessor.count/);
  rejected((doc) => { doc.accessors[0].count = 0; }, /accessor.count/);
  rejected((doc) => { doc.accessors[0].byteOffset = 2; }, /aligned/);
  rejected((doc) => { doc.accessors[0].bufferView = 99; }, /reference.*range/);
  rejected((doc) => { doc.bufferViews[0].byteStride = 8; }, /stride or alignment/);
  rejected((doc) => { doc.bufferViews[0].byteStride = 3; }, /byteStride/);
  rejected((doc) => { doc.bufferViews[0].buffer = 1; }, /bufferView.buffer/);
  rejected((doc) => { doc.meshes[0].primitives[0].attributes.POSITION = 99; }, /reference.*range/);
});

test('position min/max are optional but supplied bounds must be finite, shaped and ordered', () => {
  const doc = triangleDocument();
  delete doc.accessors[0].min;
  delete doc.accessors[0].max;
  assert.equal(validateGLB(glb(doc)).vertices, 3);
  rejected((value) => { value.accessors[0].min = [0, 0]; }, /finite values matching/);
  rejected((value) => { value.accessors[0].max = [1, '1', 0]; }, /finite values matching/);
  rejected((value) => { value.accessors[0].min = [2, 0, 0]; }, /min exceeds max/);
  rejected((value) => { value.accessors[1].max = [3]; }, /index bounds/);
});

test('support only indexed TRIANGLES and reject invalid index counts and types', () => {
  rejected((doc) => { doc.meshes[0].primitives[0].mode = 5; }, /unsupported primitive mode/);
  rejected((doc) => { delete doc.meshes[0].primitives[0].indices; }, /only indexed TRIANGLES/);
  rejected((doc) => { doc.accessors[1].count = 2; }, /divisible by 3/);
  rejected((doc) => { delete doc.accessors[1].bufferView; doc.accessors[1].componentType = 5126; }, /unsigned.*SCALAR/);
  const doc = triangleDocument();
  delete doc.meshes[0].primitives[0].mode;
  assert.equal(validateGLB(glb(doc)).triangles, 1);
});

test('vertex budget sums POSITION counts per primitive, including reused accessors', () => {
  rejected((doc) => {
    delete doc.accessors[0].bufferView;
    doc.accessors[0].count = 200001;
    doc.meshes[0].primitives.push({ ...doc.meshes[0].primitives[0] });
  }, /vertex budget/);
});

test('raw triangle budget sums indexed primitives without allocating their payloads', () => {
  rejected((doc) => {
    delete doc.accessors[1].bufferView;
    doc.accessors[1].count = 900000;
    doc.accessors.push({ componentType: 5123, count: 3, type: 'SCALAR' });
    doc.meshes[0].primitives.push({ attributes: { POSITION: 0 }, indices: 2 });
  }, /raw triangle budget/);
});

test('enforce node, joint and animation budgets', () => {
  rejected((doc) => { doc.nodes = Array.from({ length: 2049 }, () => ({})); }, /node budget/);
  rejected((doc) => {
    doc.nodes = Array.from({ length: 257 }, () => ({}));
    doc.skins = [{ joints: doc.nodes.map((_, i) => i) }];
  }, /joint budget/);
  rejected((doc) => { doc.animations = Array.from({ length: 129 }, () => ({})); }, /animation budget/);
  const doc = triangleDocument();
  doc.skins = [{ joints: [0] }];
  assert.equal(validateGLB(glb(doc)).joints, 1);
});

test('count budgets are inclusive at the allowed endpoints', () => {
  const doc = triangleDocument();
  doc.nodes = Array.from({ length: 2048 }, () => ({}));
  doc.skins = [{ joints: Array.from({ length: 256 }, (_, i) => i) }];
  doc.animations = Array.from({ length: 128 }, () => ({}));
  delete doc.accessors[0].bufferView;
  doc.accessors[0].count = 400000;
  delete doc.accessors[1].bufferView;
  doc.accessors[1].count = 900000;
  const result = validateGLB(glb(doc));
  assert.deepEqual([result.vertices, result.triangles, result.joints, result.clipNames.length], [400000, 300000, 256, 128]);
});

test('oversize ArrayBuffer fails before container parsing (no large fixture is written)', () => {
  assert.throws(() => validateGLB(new ArrayBuffer(50 * 1024 * 1024 + 4)), /50 MiB budget/);
});

test('sparse accessor metadata has bounded index/value ranges', () => {
  const doc = triangleDocument();
  delete doc.accessors[0].bufferView;
  doc.accessors[0].sparse = {
    count: 1,
    indices: { bufferView: 1, componentType: 5123 },
    values: { bufferView: 0 }
  };
  assert.equal(validateGLB(glb(doc)).vertices, 3);
  doc.accessors[0].sparse.count = 4;
  assert.throws(() => validateGLB(glb(doc)), /sparse.count/);
  doc.accessors[0].sparse.count = 1;
  doc.accessors[0].sparse.values.byteOffset = 36;
  assert.throws(() => validateGLB(glb(doc)), /bufferView bounds/);
});
