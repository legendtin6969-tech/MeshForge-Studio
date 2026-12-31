import zlib from 'node:zlib';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION_2 = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

/**
 * Parses a GLB v2 binary into its JSON document and BIN chunk buffer.
 */
export function parseGlbChunks(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 20) {
    throw new Error('GLB too small (< 20 bytes)');
  }
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const declaredLength = buf.readUInt32LE(8);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`);
  }
  if (version !== GLB_VERSION_2) {
    throw new Error(`Unsupported GLB version: ${version}`);
  }
  if (declaredLength > buf.length) {
    throw new Error(`Truncated GLB: declared ${declaredLength} > actual ${buf.length}`);
  }

  let offset = 12;
  let json = null;
  let bin = Buffer.alloc(0);

  while (offset + 8 <= declaredLength) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + chunkLen > declaredLength) {
      throw new Error('Truncated GLB chunk');
    }
    const chunkData = buf.subarray(offset, offset + chunkLen);
    if (chunkType === CHUNK_JSON) {
      const jsonStr = chunkData.toString('utf8').replace(/\0+$/, '').trim();
      json = JSON.parse(jsonStr);
    } else if (chunkType === CHUNK_BIN) {
      bin = Buffer.from(chunkData);
    }
    offset += chunkLen;
  }

  if (!json) {
    throw new Error('GLB missing JSON chunk');
  }
  return { json, bin, byteLength: buf.length };
}

/**
 * Encodes a glTF JSON document and optional BIN buffer into a valid 4-byte aligned GLB v2 buffer.
 */
export function encodeGlb(json, bin = Buffer.alloc(0)) {
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad > 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]); // space padding per glTF 2.0 spec
  }

  let binBuf = Buffer.isBuffer(bin) ? bin : Buffer.from(bin);
  const binPad = (4 - (binBuf.length % 4)) % 4;
  if (binBuf.length > 0 && binPad > 0) {
    binBuf = Buffer.concat([binBuf, Buffer.alloc(binPad, 0x00)]);
  }

  const totalLen = 12 + 8 + jsonBuf.length + (binBuf.length > 0 ? 8 + binBuf.length : 0);
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(GLB_MAGIC, 0);
  out.writeUInt32LE(GLB_VERSION_2, 4);
  out.writeUInt32LE(totalLen, 8);

  let offset = 12;
  out.writeUInt32LE(jsonBuf.length, offset);
  out.writeUInt32LE(CHUNK_JSON, offset + 4);
  offset += 8;
  jsonBuf.copy(out, offset);
  offset += jsonBuf.length;

  if (binBuf.length > 0) {
    out.writeUInt32LE(binBuf.length, offset);
    out.writeUInt32LE(CHUNK_BIN, offset + 4);
    offset += 8;
    binBuf.copy(out, offset);
  }
  return out;
}

/**
 * Inspects a GLB v2 buffer and extracts geometry and PBR texture telemetry.
 */
export function parseGlbStats(input) {
  const { json, byteLength } = parseGlbChunks(input);
  const accessors = json.accessors || [];
  const meshes = json.meshes || [];
  const materials = json.materials || [];
  const textures = json.textures || [];
  const images = json.images || [];

  let vertices = 0;
  let triangles = 0;
  let primitives = 0;

  for (const mesh of meshes) {
    for (const prim of mesh.primitives || []) {
      primitives += 1;
      const posIdx = prim.attributes?.POSITION;
      if (typeof posIdx === 'number' && accessors[posIdx]) {
        vertices += Number(accessors[posIdx].count || 0);
      }
      const mode = prim.mode ?? 4; // 4 = TRIANGLES
      if (mode === 4) {
        if (typeof prim.indices === 'number' && accessors[prim.indices]) {
          triangles += Math.floor(Number(accessors[prim.indices].count || 0) / 3);
        } else if (typeof posIdx === 'number' && accessors[posIdx]) {
          triangles += Math.floor(Number(accessors[posIdx].count || 0) / 3);
        }
      }
    }
  }

  let hasBaseColorMap = false;
  let hasMetallicRoughnessMap = false;
  let hasNormalMap = false;
  let hasEmissiveMap = false;
  let hasOcclusionMap = false;

  for (const mat of materials) {
    const pbr = mat.pbrMetallicRoughness || {};
    if (pbr.baseColorTexture) hasBaseColorMap = true;
    if (pbr.metallicRoughnessTexture) hasMetallicRoughnessMap = true;
    if (mat.normalTexture) hasNormalMap = true;
    if (mat.emissiveTexture) hasEmissiveMap = true;
    if (mat.occlusionTexture) hasOcclusionMap = true;
  }

  const hasPbrTextures =
    hasBaseColorMap || hasMetallicRoughnessMap || hasNormalMap || hasEmissiveMap || hasOcclusionMap || textures.length > 0;

  return {
    valid: true,
    format: 'GLB 2.0',
    byteLength,
    meshes: meshes.length,
    primitives,
    vertices,
    triangles,
    materials: materials.length,
    textures: textures.length,
    images: images.length,
    hasPbrTextures,
    pbrMaps: {
      baseColor: hasBaseColorMap,
      metallicRoughness: hasMetallicRoughnessMap,
      normal: hasNormalMap,
      emissive: hasEmissiveMap,
      occlusion: hasOcclusionMap,
    },
  };
}

function decodeGlbImageEntry(img, bufferViews, bin) {
  if (!img) return null;
  if (typeof img.bufferView === 'number') {
    const bv = bufferViews[img.bufferView];
    if (!bv) return null;
    const start = bv.byteOffset || 0;
    const len = bv.byteLength || 0;
    if (start + len > bin.length || len < 64) return null;
    return {
      mimeType: img.mimeType || 'image/png',
      buffer: Buffer.from(bin.subarray(start, start + len)),
    };
  }
  if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
    const m = img.uri.match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return null;
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length < 64) return null;
    return { mimeType: m[1] || img.mimeType || 'image/png', buffer: buf };
  }
  return null;
}

/**
 * Extracts embedded baseColor PBR image buffers from a GLB v2 binary for output safety moderation.
 * Supports both binary bufferView images and base64 data URIs (e.g. Hunyuan3D-2.1).
 */
export function extractGlbBaseColorImages(input) {
  const { json, bin } = parseGlbChunks(input);
  const materials = json.materials || [];
  const textures = json.textures || [];
  const images = json.images || [];
  const bufferViews = json.bufferViews || [];
  const seen = new Set();
  const out = [];

  for (const mat of materials) {
    const texIdx = mat?.pbrMetallicRoughness?.baseColorTexture?.index;
    if (typeof texIdx !== 'number') continue;
    const tex = textures[texIdx];
    const imgIdx = tex?.source;
    if (typeof imgIdx !== 'number' || seen.has(imgIdx)) continue;
    seen.add(imgIdx);
    const decoded = decodeGlbImageEntry(images[imgIdx], bufferViews, bin);
    if (decoded) out.push(decoded);
  }

  // Fallback: inspect first embedded image if no material explicitly marked baseColorTexture
  if (out.length === 0 && images.length > 0) {
    const decoded = decodeGlbImageEntry(images[0], bufferViews, bin);
    if (decoded) out.push(decoded);
  }
  return out;
}

/**
 * Strips all textures, images, samplers, and unused bufferViews from a GLB v2
 * to produce a distinct, strictly matte-clay preview asset that never leaks paid PBR files.
 */
export function stripGlbToClayPreview(input) {
  const { json, bin } = parseGlbChunks(input);
  const cloned = JSON.parse(JSON.stringify(json));

  // Remove image/texture/sampler references completely
  delete cloned.images;
  delete cloned.textures;
  delete cloned.samplers;

  // Replace materials with neutral matte clay
  cloned.materials = [
    {
      name: 'MeshForge_Clay_Preview',
      pbrMetallicRoughness: {
        baseColorFactor: [0.68, 0.72, 0.78, 1.0],
        metallicFactor: 0.06,
        roughnessFactor: 0.76,
      },
    },
  ];

  // Point every primitive to material 0 and strip vertex color attributes if desired?
  // Keep geometry normals & positions intact; remap material index cleanly.
  for (const mesh of cloned.meshes || []) {
    for (const prim of mesh.primitives || []) {
      prim.material = 0;
      if (prim.attributes) {
        delete prim.attributes.TEXCOORD_0;
        delete prim.attributes.TEXCOORD_1;
        delete prim.attributes.COLOR_0;
      }
    }
  }

  // Keep only bufferViews referenced by accessors so texture bytes are completely purged!
  const usedViewIndices = new Set();
  for (const acc of cloned.accessors || []) {
    if (typeof acc.bufferView === 'number') usedViewIndices.add(acc.bufferView);
    if (acc.sparse?.indices && typeof acc.sparse.indices.bufferView === 'number') {
      usedViewIndices.add(acc.sparse.indices.bufferView);
    }
    if (acc.sparse?.values && typeof acc.sparse.values.bufferView === 'number') {
      usedViewIndices.add(acc.sparse.values.bufferView);
    }
  }

  const oldViews = cloned.bufferViews || [];
  const viewRemap = new Map();
  const newViews = [];
  const binSlices = [];
  let runningOffset = 0;

  for (let i = 0; i < oldViews.length; i++) {
    if (!usedViewIndices.has(i)) continue;
    const view = oldViews[i];
    const start = view.byteOffset || 0;
    const len = view.byteLength || 0;
    if (start + len > bin.length) continue;

    // 4-byte align each slice inside the rebuilt BIN chunk
    const pad = (4 - (runningOffset % 4)) % 4;
    if (pad > 0) {
      binSlices.push(Buffer.alloc(pad, 0));
      runningOffset += pad;
    }

    const slice = bin.subarray(start, start + len);
    const newView = {
      ...view,
      buffer: 0,
      byteOffset: runningOffset,
      byteLength: len,
    };
    viewRemap.set(i, newViews.length);
    newViews.push(newView);
    binSlices.push(slice);
    runningOffset += len;
  }

  // Update accessor bufferView indices
  for (const acc of cloned.accessors || []) {
    if (typeof acc.bufferView === 'number' && viewRemap.has(acc.bufferView)) {
      acc.bufferView = viewRemap.get(acc.bufferView);
    }
    if (acc.sparse?.indices && typeof acc.sparse.indices.bufferView === 'number') {
      acc.sparse.indices.bufferView = viewRemap.get(acc.sparse.indices.bufferView);
    }
    if (acc.sparse?.values && typeof acc.sparse.values.bufferView === 'number') {
      acc.sparse.values.bufferView = viewRemap.get(acc.sparse.values.bufferView);
    }
  }

  const newBin = binSlices.length > 0 ? Buffer.concat(binSlices) : Buffer.alloc(0);
  cloned.bufferViews = newViews;
  cloned.buffers = newBin.length > 0 ? [{ byteLength: newBin.length }] : [];

  return encodeGlb(cloned, newBin);
}

// --- Pure-JS PNG generator for synthetic test PBR GLBs ---
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSolidGradientPng(width, height, colorFn) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colorFn(x, y, width, height);
      const off = y * stride + 1 + x * 3;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

/**
 * Generates a deterministic valid GLB v2 faceted gem/crystal mesh for automated testing.
 * When `textured: true`, embeds real PNG baseColor & metallicRoughness PBR textures.
 */
export function buildSyntheticTestGlb({ textured = true } = {}) {
  // Build a faceted octahedron-prism (clean silhouette, proper per-face normals & UVs)
  const top = [0, 0.9, 0];
  const bot = [0, -0.9, 0];
  const ring = [];
  const sides = 8;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push([Math.cos(a) * 0.58, 0.08 * (i % 2 === 0 ? 1 : -1), Math.sin(a) * 0.58]);
  }

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  function pushTri(a, b, c, u0, u1, u2) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    uvs.push(...u0, ...u1, ...u2);
    indices.push(base, base + 1, base + 2);
  }

  for (let i = 0; i < sides; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % sides];
    pushTri(top, p2, p1, [0.5, 0], [1, 1], [0, 1]);
    pushTri(bot, p1, p2, [0.5, 1], [0, 0], [1, 0]);
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]);
    maxX = Math.max(maxX, positions[i]);
    minY = Math.min(minY, positions[i + 1]);
    maxY = Math.max(maxY, positions[i + 1]);
    minZ = Math.min(minZ, positions[i + 2]);
    maxZ = Math.max(maxZ, positions[i + 2]);
  }

  const posBuf = Buffer.from(new Float32Array(positions).buffer);
  const normBuf = Buffer.from(new Float32Array(normals).buffer);
  const uvBuf = Buffer.from(new Float32Array(uvs).buffer);
  const idxBuf = Buffer.from(new Uint16Array(indices).buffer);

  const chunks = [];
  const bufferViews = [];
  let offset = 0;
  function addView(buf, target) {
    const pad = (4 - (offset % 4)) % 4;
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad, 0));
      offset += pad;
    }
    const idx = bufferViews.length;
    const view = { buffer: 0, byteOffset: offset, byteLength: buf.length };
    if (target) view.target = target;
    bufferViews.push(view);
    chunks.push(buf);
    offset += buf.length;
    return idx;
  }

  const posView = addView(posBuf, 34962);
  const normView = addView(normBuf, 34962);
  const uvView = addView(uvBuf, 34962);
  const idxView = addView(idxBuf, 34963);

  const accessors = [
    {
      bufferView: posView,
      componentType: 5126,
      count: positions.length / 3,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
    {
      bufferView: normView,
      componentType: 5126,
      count: normals.length / 3,
      type: 'VEC3',
    },
    {
      bufferView: uvView,
      componentType: 5126,
      count: uvs.length / 2,
      type: 'VEC2',
    },
    {
      bufferView: idxView,
      componentType: 5123,
      count: indices.length,
      type: 'SCALAR',
    },
  ];

  const json = {
    asset: { version: '2.0', generator: 'MeshForge Synthetic Test Adapter' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'TestCrystal' }],
    meshes: [
      {
        name: 'TestCrystalMesh',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, ...(textured ? { TEXCOORD_0: 2 } : {}) },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      textured
        ? {
            name: 'CrystalPBR',
            pbrMetallicRoughness: {
              baseColorTexture: { index: 0 },
              metallicRoughnessTexture: { index: 1 },
              metallicFactor: 0.72,
              roughnessFactor: 0.35,
            },
          }
        : {
            name: 'ClayPreview',
            pbrMetallicRoughness: {
              baseColorFactor: [0.68, 0.72, 0.78, 1.0],
              metallicFactor: 0.06,
              roughnessFactor: 0.76,
            },
          },
    ],
    accessors,
    bufferViews,
    buffers: [],
  };

  if (textured) {
    const baseColorPng = makeSolidGradientPng(32, 32, (x, y, w, h) => [
      Math.round(35 + (x / w) * 140),
      Math.round(180 - (y / h) * 70),
      Math.round(215 - (x / w) * 55),
    ]);
    const mrPng = makeSolidGradientPng(32, 32, (_x, y, _w, h) => [
      0,
      Math.round(70 + (y / h) * 90),
      195,
    ]);
    const bcView = addView(baseColorPng);
    const mrView = addView(mrPng);
    json.images = [
      { bufferView: bcView, mimeType: 'image/png', name: 'baseColor' },
      { bufferView: mrView, mimeType: 'image/png', name: 'metallicRoughness' },
    ];
    json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
    json.textures = [
      { sampler: 0, source: 0 },
      { sampler: 0, source: 1 },
    ];
  }

  const bin = Buffer.concat(chunks);
  json.buffers = [{ byteLength: bin.length }];
  return encodeGlb(json, bin);
}
