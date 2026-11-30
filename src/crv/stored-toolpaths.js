import { archiveId, declaration, matches, readParameter, readParameterBody, versionRecord, wideString } from './archive.js';
import { readHeaderTool } from './stored-tools.js';

const nodeClass = declaration('mcToolpathNode');
const folderClass = declaration('mcToolpathGroupNode');
const folderReference = [4, 128, 3, 0, 0, 0, 255, 254, 255];
const MAX_NODES = 240;
const MAX_FOLDER_DEPTH = 8;
const nodeReference = [1, 128, 3, 0, 0, 0, 255, 254, 255];
const entityGroup = declaration('veEntityGroup');
const parameterClass = declaration('utParameter');
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const ascii = new TextDecoder();
const knownFields = new Set(['ToolpathType', 'EditingDialog', '_ppdInMM', '_ppdStartDepth', '_ppdCutDepth',
  '_ppdUseTabs', '_ppdTabLength', '_ppdTabThickness', '_ppdAllowance', '_ppdProfileMode',
  '_ppdDoFluting', '_ppdProjectToolpath', '_ppd3dTabs']);
const recipeFields = /^(?:_vcpd|_mtpkpd|_mtpkptpd|_vcgf(?:FilterUsed|SetDepthFromGeometry)$)/;
const profileSides = new Map([['Profile Outside', 'outside'], ['Profile Inside', 'inside'], ['Profile On', 'on']]);

function nodeAt(bytes, view, body) {
  if (body + 4 > bytes.length || view.getUint32(body, true) !== 3) return null;
  const name = wideString(bytes, body + 4, bytes.length);
  if (!name?.value || name.value.length > 254 || /[\x00-\x1f]/u.test(name.value) || !versionRecord(bytes, view, name.end)) return null;
  return { name: name.value, id: ascii.decode(bytes.subarray(name.end + 28, name.end + 64)), end: name.end + 64 };
}

function childrenAt(bytes, view, node) {
  const { end } = node;
  if (end + 7 > bytes.length || bytes[end] > 1 || bytes[end + 1] || bytes[end + 2]) return null;
  return view.getUint32(end + 3, true);
}

function operationStart(bytes, view, node) {
  const position = node.end + 1;
  if (position + 2 > bytes.length || bytes[node.end] > 1) return null;
  const tag = view.getUint16(position, true);
  let body = position + 2;
  if (tag === 0xffff) {
    if (position + 6 > bytes.length || view.getUint16(position + 2, true) !== 1) return null;
    const length = view.getUint16(position + 4, true);
    body = position + 6 + length;
    if (length > 48 || body > bytes.length || !/^mc[A-Za-z]+Toolpath$/.test(ascii.decode(bytes.subarray(position + 6, body)))) return null;
  } else if (tag <= 0x8000) return null;
  if (body + 24 > bytes.length || view.getUint32(body, true) !== 10 ||
    !bytes.subarray(body + 4, body + 20).some(Boolean)) return null;
  const name = wideString(bytes, body + 20, bytes.length);
  return name?.value === node.name ? name.end : null;
}

function readSelection(bytes, view, start, limit, known) {
  // The entity group is in the operation header, before the cached motion and recipes.
  const headerEnd = Math.min(limit, start + 4096);
  let explicit, referenceResult, multipleReferences = false;
  for (let offset = start; offset + 12 <= headerEnd; offset++) {
    if (bytes[offset] !== 1) continue;
    const type = offset + 1;
    const reference = view.getUint16(type, true);
    const literal = reference === 0xffff && matches(bytes, type, entityGroup);
    if (!literal && (reference <= 0x8000 || reference >= 0xffff)) continue;
    const body = literal ? type + entityGroup.length : type + 2;
    if (body + 9 > headerEnd || view.getUint32(body, true) !== 2 || bytes[body + 4] !== 0) continue;
    const count = view.getUint32(body + 5, true), first = body + 9;
    if (!count || first + count * 16 > headerEnd) continue;
    const ids = Array.from({ length: count }, (_, index) => archiveId(bytes.subarray(first + index * 16, first + (index + 1) * 16)));
    const resolved = ids.map(id => known.get(id));
    const selection = new Set(ids).size === count && resolved.every(members => members?.length)
      ? [...new Set(resolved.flat())] : null;
    if (literal) {
      if (explicit !== undefined) return null;
      explicit = { offset, selection };
    } else if (selection) {
      multipleReferences ||= referenceResult !== undefined;
      referenceResult = { offset, selection };
    }
  }
  return explicit !== undefined ? explicit : multipleReferences ? null : referenceResult ?? null;
}

function depthScale(read, prefix) {
  const metric = read(prefix + 'InMM', 2);
  return metric === 0 ? 25.4 : metric === 1 ? 1 : NaN;
}

function vcarveRecipe(read, select) {
  const kind = 'V-carve', prefix = '_vcpd';
  const scale = depthScale(read, prefix);
  const startDepth = read(prefix + 'StartDepth', 0) * scale;
  const flat = read(prefix + 'DoFlatBottom', 2);
  const flatDepth = read(prefix + 'FlatDepth', 0) * scale;
  if (read(prefix + 'Version', 1) !== 6 || !(startDepth >= 0 && startDepth < 500) ||
    !(flat === 0 || flat === 1 && startDepth === 0 && flatDepth >= 0.01 && flatDepth <= 500)) return { kind };
  const standard = ['UseAreClearTool', 'ProjectToolpath', 'UseSelectionOrder', 'UseStartPoint'].every(name => read(prefix + name, 2) === 0) &&
    ['StartDepthFormula', 'FlatDepthFormula'].every(name => read(prefix + name, 3) === '');
  const selection = standard ? select() : null;
  return { kind, startDepth, ...(flat ? { cutDepth: flatDepth } : {}),
    ...(selection ? { vcarve: { selection } } : {}) };
}

function pocketRecipe(read, select) {
  const kind = 'Pocket', prefix = '_mtpkpd';
  const scale = depthScale(read, prefix);
  const startDepth = read(prefix + 'StartDepth', 0) * scale, cutDepth = read(prefix + 'CutDepth', 0) * scale;
  if (read(prefix + 'Version', 1) !== 1 || !(startDepth >= 0 && cutDepth >= 0.01 && startDepth + cutDepth <= 500)) return { kind };
  const standard = ['DoRaster', 'ProjectToolpath', 'UseSelectionOrder'].every(name => read(prefix + name, 2) === 0) &&
    ['StartDepthFormula', 'CutDepthFormula', 'AllowanceFormula'].every(name => read(prefix + name, 3) === '') &&
    read(prefix + 'Allowance', 0) === 0 && read(prefix + 'PocketMode', 1) === 0 &&
    read('_mtpkptpdVersion', 1) === 1 && read('_mtpkptpdDoRamping', 2) === 0 &&
    read('_vcgfFilterUsed', 2) === 0 && read('_vcgfSetDepthFromGeometry', 2) === 0;
  const selection = standard ? select() : null;
  return { kind, startDepth, cutDepth, ...(selection ? { pocket: { selection } } : {}) };
}

function parameterReference(bytes, view, start, end) {
  const limit = Math.min(end, start + 4096);
  const identity = field => field?.name === 'db_geom_id' && field.type === 3 && uuid.test(field.value);
  const version = field => field?.name === 'db_version' && field.type === 1 && field.value === 1;
  for (let offset = start; offset + parameterClass.length + 4 <= limit; offset++) {
    if (bytes[offset] !== 255 || !matches(bytes, offset, parameterClass)) continue;
    const first = readParameterBody(bytes, view, offset + parameterClass.length, limit);
    if (!first || first.end + 2 > limit) return null;
    const tag = view.getUint16(first.end, true);
    if (tag <= 0x8000 || tag === 0xffff) return null;
    const second = readParameter(bytes, view, first.end, limit, tag);
    return identity(first) && version(second) || version(first) && identity(second) ? tag : null;
  }
  return null;
}

function readRecipe(bytes, view, start, limit, known, parameterTag, readTool) {
  if (!parameterTag) return {};
  const fields = new Map(), ambiguous = new Set();
  const header = [parameterTag & 255, parameterTag >>> 8, 2, 0, 0, 0];
  let selectionEnd = limit;
  for (let offset = start; offset + 10 <= limit; offset++) {
    if (bytes[offset] !== header[0] || !matches(bytes, offset, header)) continue;
    const parameter = readParameter(bytes, view, offset, limit, parameterTag);
    if (!parameter || !(knownFields.has(parameter.name) || recipeFields.test(parameter.name))) continue;
    if (parameter.name === 'ToolpathType') selectionEnd = Math.min(selectionEnd, offset);
    const other = fields.get(parameter.name);
    if (other && (other.type !== parameter.type || other.value !== parameter.value)) ambiguous.add(parameter.name);
    fields.set(parameter.name, parameter);
    offset = parameter.end - 1;
  }
  const read = (name, type) => !ambiguous.has(name) && fields.get(name)?.type === type ? fields.get(name).value : undefined;
  const kind = read('ToolpathType', 3);
  if (!kind || /[\x00-\x1f]/u.test(kind) || kind.length > 100) return {};
  const source = readSelection(bytes, view, start, selectionEnd, known);
  const tool = readTool(start, Math.min(selectionEnd, source?.offset ?? limit), source?.offset);
  const toolDetails = tool ? { tool } : {};
  const select = () => source?.selection;
  if (kind === 'VCarveToolpath') {
    if (read('EditingDialog', 3) === 'ui3CarvingForm') return { kind: 'Sketch carving', ...toolDetails };
    return { ...vcarveRecipe(read, select), ...toolDetails };
  }
  if (kind === 'Pocket') return { ...pocketRecipe(read, select), ...toolDetails };
  const label = { RoughMachine: '3D roughing', FinishMachine: '3D finishing' }[kind] ?? kind;
  const side = profileSides.get(kind);
  if (!side) return { kind: label, ...toolDetails };
  const scale = depthScale(read, '_ppd');
  const startDepth = read('_ppdStartDepth', 0) * scale, cutDepth = read('_ppdCutDepth', 0) * scale;
  if (!(startDepth >= 0 && cutDepth > 0 && startDepth + cutDepth <= 500)) return { kind: label, ...toolDetails };
  const selection = select();
  const tabs = read('_ppdUseTabs', 2);
  const tabWidth = read('_ppdTabLength', 0) * scale, tabHeight = read('_ppdTabThickness', 0) * scale;
  const usableTabs = tabs === 0 || (tabs === 1 && tabWidth >= 0.1 && tabWidth <= 1000 && tabHeight >= 0.1 && tabHeight <= 500);
  const standard = read('_ppdAllowance', 0) === 0 && read('_ppdProfileMode', 1) === 0 &&
    ['_ppdDoFluting', '_ppdProjectToolpath', '_ppd3dTabs'].every(name => read(name, 2) === 0);
  return { kind: label, startDepth, cutDepth, ...toolDetails,
    ...(selection && usableTabs && standard ? { profile: { selection, side, ...(tabs ? { tabs: true, tabWidth, tabHeight } : {}) } } : {}) };
}

export function readStoredToolpaths(bytes, known) {
  if (!bytes || bytes.length < 110 || !matches(bytes, 0, [6, 0, 0, 0, 1, 0, 0, 0]) || !matches(bytes, 8, nodeClass)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const root = nodeAt(bytes, view, 8 + nodeClass.length);
  if (root?.name !== 'Root' || childrenAt(bytes, view, root) !== 2 || !matches(bytes, root.end + 7, nodeReference)) return null;
  const top = nodeAt(bytes, view, root.end + 9);
  if (top?.name !== 'Top') return null;
  const expected = childrenAt(bytes, view, top);
  if (expected === null || expected > MAX_NODES) return null;

  // The tree is serialized in preorder. Operation motion can occupy megabytes
  // between two typed nodes, so use child counts to verify the recovered hierarchy.
  const entries = [], ids = new Set([root.id, top.id]);
  const stack = [{ name: 'Top', remaining: expected }];
  let bottom, firstFolderClass = false;
  for (let offset = top.end + 7; offset + nodeReference.length <= bytes.length; offset++) {
    const literal = bytes[offset] === 255 && matches(bytes, offset, folderClass);
    const folder = literal || (firstFolderClass && bytes[offset] === 4 && matches(bytes, offset, folderReference));
    if (!folder && (bytes[offset] !== 1 || !matches(bytes, offset, nodeReference))) continue;
    const node = nodeAt(bytes, view, offset + (literal ? folderClass.length : 2));
    if (!node) continue;
    const start = folder ? null : operationStart(bytes, view, node);
    const children = start === null ? childrenAt(bytes, view, node) : null;
    if (!folder && start === null) {
      if (node.name === 'Bottom' && children === 0) { bottom = offset; break; }
      continue;
    }

    while (stack.length && stack.at(-1).remaining === 0) stack.pop();
    if (!stack.length || entries.length >= MAX_NODES || ids.has(node.id)) return null;
    ids.add(node.id);
    stack.at(-1).remaining--;
    const path = stack.slice(1).map(frame => frame.name);
    entries.push({ offset, start, name: node.name, path });
    if (folder) {
      if (children === null || children > MAX_NODES || path.length >= MAX_FOLDER_DEPTH) return null;
      if (literal && entries.length === 1) firstFolderClass = true;
      stack.push({ name: node.name, remaining: children });
    }
    offset = (folder ? node.end + 7 : start) - 1;
  }
  if (bottom === undefined || stack.some(frame => frame.remaining)) return null;

  const first = entries.findIndex(node => node.start !== null);
  const parameterTag = first === -1 ? null : parameterReference(bytes, view, entries[first].start, entries[first + 1]?.offset ?? bottom) ??
    (entries.some(node => node.start === null) ? null : 0x8009);
  let firstClass;
  return entries.flatMap((node, index) => {
    if (node.start === null) return [];
    const readTool = (start, limit, selectionOffset) => {
      const result = readHeaderTool(bytes, view, start, limit, selectionOffset, firstClass);
      if (index === 0) firstClass = result?.declared;
      return result?.tool;
    };
    const path = node.path.length ? { folder: node.path } : {};
    return [{ name: node.name, ...path,
      ...readRecipe(bytes, view, node.start, entries[index + 1]?.offset ?? bottom, known, parameterTag, readTool) }];
  });
}
