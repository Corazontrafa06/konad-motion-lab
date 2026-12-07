'use strict';

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_VERTICES = 400000;
const MAX_TRIANGLES = 300000;
const MAX_ACCESSOR_COUNT = MAX_TRIANGLES * 3;
const COMPRESSED = new Set([
  'KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu'
]);
// Extensions understood by the standard GLTFLoader without a separate decoder.
const SUPPORTED_REQUIRED = new Set([
  'KHR_lights_punctual', 'KHR_materials_anisotropy', 'KHR_materials_clearcoat',
  'KHR_materials_dispersion', 'KHR_materials_emissive_strength', 'KHR_materials_ior',
  'KHR_materials_iridescence', 'KHR_materials_sheen', 'KHR_materials_specular',
  'KHR_materials_transmission', 'KHR_materials_unlit', 'KHR_materials_volume',
  'KHR_mesh_quantization', 'KHR_texture_transform', 'EXT_mesh_gpu_instancing',
  'EXT_texture_webp', 'EXT_texture_avif'
]);
const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function fail(message) { throw new Error(`Invalid GLB: ${message}`); }
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  return value;
}
function array(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  return value;
}
function integer(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${label} is out of range`);
  return value;
}
function reference(values, index, label) {
  integer(index, label);
  if (index >= values.length) fail(`${label} reference is out of range`);
  return values[index];
}
function offset(value, label) { return value === undefined ? 0 : integer(value, label); }

// This is a bounded container/metadata gate, not an audit of every raw index, pixel,
// animation sample or skin weight. Never fetches or resolves a URI.
function validateGLB(arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer)) throw new TypeError('validateGLB accepts an ArrayBuffer only');
  const bytes = arrayBuffer.byteLength;
  if (bytes > MAX_BYTES) fail('file exceeds the 50 MiB budget');
  if (bytes < 28) fail('container is truncated (JSON and BIN chunks are required)');
  const data = new DataView(arrayBuffer);
  if (data.getUint32(0, true) !== 0x46546c67) fail('bad GLB magic');
  if (data.getUint32(4, true) !== 2) fail('only binary GLB version 2 is supported');
  if (data.getUint32(8, true) !== bytes) fail('header length does not match the complete file');
  function chunk(start, type, label) {
    if (start + 8 > bytes) fail(`${label} chunk header is truncated`);
    const length = data.getUint32(start, true);
    if (length % 4 !== 0) fail(`${label} chunk length must be 4-byte aligned`);
    if (data.getUint32(start + 4, true) !== type) fail(`expected ${label} chunk`);
    if (length > bytes - start - 8) fail(`${label} chunk exceeds file bounds`);
    return { start: start + 8, length, end: start + 8 + length };
  }
  const json = chunk(12, 0x4e4f534a, 'JSON');
  const bin = chunk(json.end, 0x004e4942, 'BIN');
  if (bin.end !== bytes) fail('container must contain exactly JSON then BIN, without trailing chunks');
  let document;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(arrayBuffer, json.start, json.length));
    document = JSON.parse(text);
  } catch {
    fail('JSON chunk must contain valid UTF-8 JSON');
  }
  object(document, 'document');

  // Inspect all nesting, including extras and undeclared optional extensions, before
  // interpreting geometry. Only direct document.images entries may carry data URIs.
  const imageObjects = new Set(Array.isArray(document.images) ? document.images : []);
  const pending = [document];
  while (pending.length) {
    const current = pending.pop();
    for (const key of Object.keys(current)) {
      const value = current[key];
      if (COMPRESSED.has(key) || (typeof value === 'string' && COMPRESSED.has(value))) {
        fail('Draco, meshopt and KTX2 compression require an unavailable decoder');
      }
      if (typeof value === 'number' && !Number.isFinite(value)) fail('document contains a non-finite number');
      if (key === 'mimeType' && typeof value === 'string' && value.toLowerCase() === 'image/ktx2') {
        fail('KTX2 images require an unavailable decoder');
      }
      if (key === 'uri') {
        const match = typeof value === 'string' && /^data:image\/([a-z0-9.+-]+)(?:;[^,\r\n]*)?,/i.exec(value);
        if (!imageObjects.has(current) || !match) fail('external or buffer URIs are forbidden; images need bufferView or data:image/...');
        if (match[1].toLowerCase() === 'ktx2') fail('KTX2 images require an unavailable decoder');
      }
      if (value && typeof value === 'object') pending.push(value);
    }
  }

  const asset = object(document.asset, 'asset');
  if (asset.version !== '2.0' || (asset.minVersion !== undefined && asset.minVersion !== '2.0')) {
    fail('asset must use glTF 2.0');
  }
  for (const name of array(document.extensionsUsed, 'extensionsUsed')) {
    if (typeof name !== 'string') fail('extensionsUsed entries must be strings');
  }
  for (const name of array(document.extensionsRequired, 'extensionsRequired')) {
    if (typeof name !== 'string') fail('extensionsRequired entries must be strings');
    if (!SUPPORTED_REQUIRED.has(name)) fail(`unsupported required extension: ${name}`);
  }

  const buffers = array(document.buffers, 'buffers');
  if (buffers.length !== 1) fail('exactly one internal GLB buffer is required');
  const buffer = object(buffers[0], 'buffer');
  const bufferLength = integer(buffer.byteLength, 'buffer.byteLength', 0, MAX_BYTES);
  // Up to three original BIN padding bytes are legal, but are not usable view data.
  if (bufferLength > bin.length || bin.length - bufferLength > 3) fail('BIN length does not match buffer.byteLength plus padding');

  const nodes = array(document.nodes, 'nodes');
  const skins = array(document.skins, 'skins');
  const animations = array(document.animations, 'animations');
  if (nodes.length > 2048) fail('node budget exceeds 2048');
  if (animations.length > 128) fail('animation budget exceeds 128');
  nodes.forEach((node) => object(node, 'node'));
  let joints = 0;
  for (const skin of skins) {
    object(skin, 'skin');
    const values = array(skin.joints, 'skin.joints');
    if (!values.length) fail('skin.joints must not be empty');
    joints += values.length; // Shared joints in different skins are counted again.
    if (joints > 256) fail('joint budget exceeds 256');
    const unique = new Set();
    for (const joint of values) {
      reference(nodes, joint, 'skin joint');
      if (unique.has(joint)) fail('skin joints must be unique');
      unique.add(joint);
    }
  }

  const views = array(document.bufferViews, 'bufferViews').map((view) => {
    object(view, 'bufferView');
    integer(view.buffer, 'bufferView.buffer', 0, 0);
    const start = offset(view.byteOffset, 'bufferView.byteOffset');
    const length = integer(view.byteLength, 'bufferView.byteLength', 1, MAX_BYTES);
    if (start > bufferLength || length > bufferLength - start) fail('bufferView exceeds internal buffer bounds');
    const stride = view.byteStride;
    if (stride !== undefined && (!Number.isInteger(stride) || stride < 4 || stride > 252 || stride % 4 !== 0)) {
      fail('bufferView.byteStride is invalid');
    }
    return { start, length, stride };
  });

  function range(viewIndex, start, count, elementBytes, componentBytes, label, packed = false) {
    const view = reference(views, viewIndex, `${label}.bufferView`);
    if (packed && view.stride !== undefined) fail(`${label} must use a packed bufferView`);
    const stride = view.stride ?? elementBytes;
    if (stride < elementBytes || stride % componentBytes !== 0 || start % componentBytes !== 0 || (view.start + start) % componentBytes !== 0) {
      fail(`${label} stride or alignment is invalid`);
    }
    if (start > view.length || (count - 1) * stride + elementBytes > view.length - start) {
      fail(`${label} exceeds bufferView bounds`);
    }
  }

  const accessors = array(document.accessors, 'accessors').map((accessor) => {
    object(accessor, 'accessor');
    const count = integer(accessor.count, 'accessor.count (cap 900000)', 1, MAX_ACCESSOR_COUNT);
    integer(accessor.componentType, 'accessor.componentType');
    const componentBytes = COMPONENT_BYTES[accessor.componentType];
    const type = accessor.type;
    if (!componentBytes || typeof type !== 'string' || !/^(SCALAR|VEC[234]|MAT[234])$/.test(type)) {
      fail('unsupported accessor componentType or type');
    }
    const components = TYPE_COMPONENTS[type];
    // Small-component matrix columns have 4-byte padding in glTF.
    const columns = type.startsWith('MAT') ? Number(type[3]) : 1;
    const elementBytes = columns > 1 ? columns * Math.ceil(columns * componentBytes / 4) * 4 : components * componentBytes;
    const start = offset(accessor.byteOffset, 'accessor.byteOffset');
    if (start % componentBytes !== 0) fail('accessor.byteOffset is not component-aligned');
    if (accessor.bufferView !== undefined) {
      range(accessor.bufferView, start, count, elementBytes, componentBytes, 'accessor');
    } else if (start !== 0) fail('an accessor without a bufferView cannot have a byteOffset');
    if (accessor.normalized !== undefined && typeof accessor.normalized !== 'boolean') fail('accessor.normalized must be boolean');
    for (const bound of ['min', 'max']) {
      const values = accessor[bound];
      if (values !== undefined && (!Array.isArray(values) || values.length !== components ||
          values.some((value) => typeof value !== 'number' || !Number.isFinite(value)))) {
        fail(`accessor.${bound} must contain finite values matching its type`);
      }
    }
    if (accessor.min && accessor.max && accessor.min.some((value, i) => value > accessor.max[i])) {
      fail('accessor min exceeds max');
    }
    if (accessor.sparse !== undefined) {
      const sparse = object(accessor.sparse, 'accessor.sparse');
      const sparseCount = integer(sparse.count, 'sparse.count', 1, count);
      const indices = object(sparse.indices, 'sparse.indices');
      const values = object(sparse.values, 'sparse.values');
      if (![5121, 5123, 5125].includes(indices.componentType)) fail('invalid sparse index componentType');
      range(indices.bufferView, offset(indices.byteOffset, 'sparse.indices.byteOffset'), sparseCount,
        COMPONENT_BYTES[indices.componentType], COMPONENT_BYTES[indices.componentType], 'sparse indices', true);
      range(values.bufferView, offset(values.byteOffset, 'sparse.values.byteOffset'), sparseCount,
        elementBytes, componentBytes, 'sparse values', true);
    }
    return { ...accessor, count, type };
  });

  let vertices = 0;
  let triangles = 0;
  for (const mesh of array(document.meshes, 'meshes')) {
    object(mesh, 'mesh');
    const primitives = array(mesh.primitives, 'mesh.primitives');
    if (!primitives.length) fail('mesh.primitives must not be empty');
    for (const primitive of primitives) {
      object(primitive, 'primitive');
      if (primitive.mode !== undefined && primitive.mode !== 4) fail('unsupported primitive mode; only indexed TRIANGLES (mode 4) are supported');
      if (primitive.indices === undefined) fail('only indexed TRIANGLES primitives are supported');
      const attributes = object(primitive.attributes, 'primitive.attributes');
      const position = reference(accessors, attributes.POSITION, 'POSITION accessor');
      if (position.type !== 'VEC3' || position.componentType === 5125) fail('POSITION must use a VEC3 vertex accessor');
      vertices += position.count; // A reused POSITION accessor counts once per primitive.
      if (vertices > MAX_VERTICES) fail('vertex budget exceeds 400000 (summed per primitive)');
      for (const index of Object.values(attributes)) {
        if (reference(accessors, index, 'attribute accessor').count !== position.count) fail('attribute counts must match POSITION');
      }
      for (const target of array(primitive.targets, 'morph targets')) {
        for (const index of Object.values(object(target, 'morph target'))) {
          if (reference(accessors, index, 'morph accessor').count !== position.count) fail('morph counts must match POSITION');
        }
      }
      const indices = reference(accessors, primitive.indices, 'index accessor');
      if (indices.type !== 'SCALAR' || ![5121, 5123, 5125].includes(indices.componentType) || indices.normalized === true) {
        fail('indices must use an unsigned, non-normalized SCALAR accessor');
      }
      if (indices.count % 3 !== 0) fail('TRIANGLES index count must be divisible by 3');
      for (const bound of ['min', 'max']) {
        if (indices[bound] && (!Number.isInteger(indices[bound][0]) || indices[bound][0] < 0 || indices[bound][0] >= position.count)) {
          fail('declared index bounds exceed POSITION count');
        }
      }
      triangles += indices.count / 3;
      if (triangles > MAX_TRIANGLES) fail('raw triangle budget exceeds 300000');
    }
  }

  for (const image of array(document.images, 'images')) {
    object(image, 'image');
    if ((image.uri !== undefined) === (image.bufferView !== undefined)) fail('image needs exactly one of bufferView or data:image URI');
    if (image.bufferView !== undefined) {
      reference(views, image.bufferView, 'image.bufferView');
      if (typeof image.mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(image.mimeType)) fail('bufferView image needs an image mimeType');
    }
  }
  const clipNames = animations.map((animation, i) => {
    object(animation, 'animation');
    if (animation.name !== undefined && typeof animation.name !== 'string') fail('animation.name must be a string');
    return animation.name || `Animation ${i + 1}`;
  });
  return { document, triangles, vertices, joints, clipNames, bytes };
}

module.exports = { validateGLB };
