import { MAX_OPERATIONS, MAX_TEXT_BLOCKS, validTextContent } from '../project.js';
import { EPS } from '../geometry.js';
import { CompoundFormatError, MAX_CFB_BYTES, readCompound } from './compound.js';
import { matches } from './archive.js';
import { readEditableContours } from './contours.js';
import { readStoredToolpaths } from './stored-toolpaths.js';

function readIdentity(bytes) {
  if (!bytes || bytes.length < 12 || bytes[0] !== 1 || bytes[1] || bytes[2] || bytes[3]) {
    throw new Error('The Vectric project version stream is missing or unsupported.');
  }
  const unicode = new TextDecoder('utf-16le', { fatal: true });
  let offset = 4;
  const string = () => {
    if (bytes[offset] !== 255 || bytes[offset + 1] !== 254 || bytes[offset + 2] !== 255) {
      throw new Error('Unsupported Vectric project identity encoding.');
    }
    const count = bytes[offset + 3];
    offset += 4;
    if (!count || count > 100 || offset + count * 2 > bytes.length) throw new Error('Invalid Vectric project identity.');
    const value = unicode.decode(bytes.subarray(offset, offset + count * 2)).trim();
    offset += count * 2;
    return value;
  };
  const product = string(), version = string();
  if (!/^(VCarve(?: Desktop| Pro)?|Cut2D(?: Desktop| Pro)?)$/i.test(product) || !/^\d{1,3}\.\d{1,8}$/.test(version)) {
    throw new Error('This compound document is not a supported VCarve or Cut2D project.');
  }
  return { product, version };
}

function readMaterial(bytes, version) {
  // Confirmed against V12.0 inch and millimeter publisher projects. Geometry,
  // Z datum, sheet transforms and stored toolpaths are separate records.
  if (!version.startsWith('12.0') || !bytes || bytes.length < 78) return null;
  const layout = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (layout.getUint32(0, true) !== 8 || bytes[4] > 1 || bytes[5] !== 1) return null;
  if (layout.getFloat64(6, true) !== 0 || layout.getFloat64(14, true) !== 0 || layout.getUint32(70, true) !== 2) return null;
  const sourceUnits = bytes[4] ? 'mm' : 'in';
  const scale = bytes[4] ? 1 : 25.4;
  const width = layout.getFloat64(30, true) * scale, height = layout.getFloat64(38, true) * scale;
  const thickness = -layout.getFloat64(22, true) * scale;
  if (![width, height].every(n => n >= 1 && n <= 10000) || !(thickness >= 0.1 && thickness <= 500)) return null;
  return { width, height, thickness, sourceUnits };
}

function readPreview(bytes) {
  if (!bytes || bytes.length < 14) return null;
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  const w = bytes[6] | (bytes[7] << 8), h = bytes[8] | (bytes[9] << 8);
  if (!['GIF87a', 'GIF89a'].includes(signature) || w < 1 || h < 1 || w > 2048 || h > 2048 ||
    bytes.at(-1) !== 0x3b) return null;
  return bytes;
}

function readPreview3d(bytes) {
  if (!bytes || bytes.length < 45 || !matches(bytes, 0, [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]) ||
    !matches(bytes, bytes.length - 12, [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  return width >= 1 && height >= 1 && width <= 2048 && height <= 2048 ? bytes : null;
}

function optionalPreview(compound, path, decode) {
  try {
    return decode(compound.read(path, 512 * 1024));
  } catch (error) {
    if (!(error instanceof CompoundFormatError)) throw error;
    return null;
  }
}

function sourceSelection(editable, editableText) {
  const entries = new Map(), duplicates = new Set();
  const add = (id, members) => {
    if (entries.has(id)) duplicates.add(id);
    entries.set(id, members);
  };
  for (const shape of editable?.shapes ?? []) add(shape.originalId, [shape.originalId]);
  const textWithPlacement = new Set(editableText.filter(item => item.placement).map(item => item.originalId));
  for (const item of editable?.liveText ?? []) add(item.originalId, textWithPlacement.has(item.originalId) ? [item.originalId] : []);
  const groups = editable?.groups ?? [];
  for (const group of groups) add(group.originalId, group.members);
  for (const id of duplicates) entries.delete(id);
  for (const group of groups) {
    if (group.members.some(id => duplicates.has(id))) entries.delete(group.originalId);
  }
  return entries;
}

export function inspectCrv(buffer) {
  const compound = readCompound(buffer);
  const identity = readIdentity(compound.read('VersionData/Version', 2048));
  const material = readMaterial(compound.read('VectorData/MaterialSize', 8192), identity.version);
  const preview = optionalPreview(compound, 'PreviewData/Preview2D_GIF', readPreview);
  const preview3d = optionalPreview(compound, 'PreviewData/Preview3D_PNG', readPreview3d);
  const vectorPath = 'VectorData/2dDataV2';
  const editable = material ? readEditableContours(compound.read(vectorPath, MAX_CFB_BYTES), material) : null;
  const editableText = (editable?.liveText ?? []).filter(item => validTextContent(item.text) &&
    item.font.trim() && item.font.length <= 100 && !/[\x00-\x1f]/u.test(item.font)).slice(0, MAX_TEXT_BLOCKS);
  const toolpathPath = 'Toolpaths/ToolpathData';
  const hasStoredToolpaths = compound.paths.includes(toolpathPath);
  let savedToolpaths = null;
  if (hasStoredToolpaths && identity.version.startsWith('12.0')) {
    try {
      savedToolpaths = readStoredToolpaths(compound.read(toolpathPath, MAX_CFB_BYTES), sourceSelection(editable, editableText));
    } catch (error) {
      if (!(error instanceof CompoundFormatError)) throw error;
    }
  }
  const vectors = new Map(editable?.shapes.map(item => [item.originalId, item]));
  const textIds = new Set(editableText.filter(item => item.placement).map(item => item.originalId));
  const profileDrafts = material ? (savedToolpaths ?? []).filter(source => source.profile &&
    source.cutDepth >= 0.01 && source.startDepth + source.cutDepth <= material.thickness + EPS &&
    source.profile.selection.every(id => vectors.has(id) &&
      (source.profile.side === 'on' && !source.profile.tabs || vectors.get(id).closed))) : [];
  const profileSet = new Set(profileDrafts);
  const toolpathDrafts = material ? (savedToolpaths ?? []).flatMap(source => {
    if (profileSet.has(source)) return [{ ...source, operation: 'profile' }];
    const operation = source.pocket ? 'pocket' : source.vcarve ? 'vcarve' : null;
    if (!operation || material.thickness - source.startDepth < 0.01 ||
      source.startDepth + (source.cutDepth ?? 0) > material.thickness + EPS ||
      !source[operation].selection.every(id => textIds.has(id) || vectors.get(id)?.closed)) return [];
    return [{ ...source, operation }];
  }).slice(0, MAX_OPERATIONS) : [];
  return { ...identity, material, preview, preview3d, editable, editableText, hasVectors: compound.paths.includes(vectorPath),
    hasStoredToolpaths, savedToolpaths, profileDrafts, toolpathDrafts };
}
