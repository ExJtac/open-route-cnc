// MS-CFB sector and directory reader. Only requested streams are materialized.
const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREE = 0xffffffff;
const END = 0xfffffffe;
const MAX_DIR_ENTRIES = 4096;
export const MAX_CFB_BYTES = 16 * 1024 * 1024;
export class CompoundFormatError extends Error {}

function requireFormat(condition, message) {
  if (!condition) throw new CompoundFormatError(message);
}

const viewOf = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function readCompound(buffer) {
  const bytes = new Uint8Array(buffer);
  requireFormat(bytes.length >= 512 && bytes.length <= MAX_CFB_BYTES &&
    SIGNATURE.every((byte, index) => bytes[index] === byte), 'Choose a Vectric .crv file under 16 MB.');
  const header = viewOf(bytes);
  const major = header.getUint16(26, true), shift = header.getUint16(30, true);
  requireFormat(header.getUint16(28, true) === 0xfffe && header.getUint16(32, true) === 6 &&
    ((major === 3 && shift === 9) || (major === 4 && shift === 12)), 'Unsupported compound document sector format.');
  const size = 2 ** shift;
  requireFormat(bytes.length % size === 0, 'Truncated compound document.');
  const sectorCount = bytes.length / size - 1;
  const sector = index => {
    requireFormat(Number.isInteger(index) && index >= 0 && index < sectorCount, 'Invalid compound document sector.');
    return bytes.subarray((index + 1) * size, (index + 2) * size);
  };
  const u32 = offset => header.getUint32(offset, true);
  const fatCount = u32(44), difatCount = u32(72);
  requireFormat(fatCount > 0 && fatCount <= sectorCount && difatCount <= sectorCount &&
    u32(56) === 4096, 'Invalid compound document allocation table.');

  const fatSectors = [];
  const addFat = id => { if (id !== FREE) fatSectors.push(id); };
  for (let i = 76; i < 512; i += 4) addFat(u32(i));
  let more = u32(68);
  const difat = new Set();
  for (let j = 0; j < difatCount; j++) {
    requireFormat(!difat.has(more), 'Circular compound document allocation table.');
    difat.add(more);
    const entries = viewOf(sector(more));
    for (let i = 0; i < size - 4; i += 4) addFat(entries.getUint32(i, true));
    more = entries.getUint32(size - 4, true);
  }
  requireFormat((more === END || (!difatCount && more === FREE)) &&
    fatSectors.length === fatCount && new Set(fatSectors).size === fatCount,
  'Invalid compound document FAT index.');
  const fat = new Uint32Array(sectorCount);
  let count = 0;
  for (const id of fatSectors) {
    const entries = viewOf(sector(id));
    for (let offset = 0; offset < size && count < fat.length; offset += 4) fat[count++] = entries.getUint32(offset, true);
  }
  requireFormat(count === fat.length, 'Incomplete compound document FAT.');

  function chain(start, table, fetch, unit, expected, maximum) {
    const chunks = [];
    const visited = new Set();
    let index = start, length = 0;
    while (index !== END) {
      requireFormat(index < table.length && !visited.has(index) && length + unit <= maximum,
        'Invalid or circular compound document stream.');
      visited.add(index);
      chunks.push(fetch(index));
      length += unit;
      index = table[index];
    }
    const total = expected ?? length;
    requireFormat(total <= length && Math.ceil(total / unit) * unit === length, 'Compound document stream length does not match its declaration.');
    const data = new Uint8Array(total);
    let at = 0;
    for (const part of chunks) {
      const portion = part.subarray(0, Math.min(part.length, total - at));
      data.set(portion, at);
      at += portion.length;
    }
    return data;
  }

  const dir = chain(u32(48), fat, sector, size, undefined, MAX_DIR_ENTRIES * 128);
  requireFormat(dir.length >= 128 && dir[66] === 5, 'Invalid compound document directory.');
  const directory = viewOf(dir);
  const utf16 = new TextDecoder('utf-16le', { fatal: true });
  const entryAt = index => {
    const base = index * 128;
    requireFormat(base + 128 <= dir.length, 'Invalid compound document directory entry.');
    const type = dir[base + 66], length = directory.getUint16(base + 64, true);
    requireFormat(length >= 2 && length <= 64 && length % 2 === 0 &&
      directory.getUint16(base + length - 2, true) === 0, 'Invalid compound document stream name.');
    const name = utf16.decode(dir.subarray(base, base + length - 2));
    requireFormat(name && !/[\/\\\u0000]/.test(name), 'Invalid compound document stream name.');
    const low = directory.getUint32(base + 120, true), high = directory.getUint32(base + 124, true);
    requireFormat(!high && low <= bytes.length, 'Compound document stream exceeds the supported size.');
    return { name, type, length: low, first: directory.getUint32(base + 116, true),
      left: directory.getUint32(base + 68, true), right: directory.getUint32(base + 72, true),
      child: directory.getUint32(base + 76, true) };
  };
  const root = entryAt(0);
  const names = new Map();
  const seen = new Set([0]);
  const working = [{ index: root.child, parent: '', depth: 0 }];
  while (working.length) {
    const { index, parent, depth } = working.pop();
    if (index === FREE) continue;
    requireFormat(!seen.has(index) && depth <= 24, 'Invalid compound document storage hierarchy.');
    seen.add(index);
    const element = entryAt(index);
    const path = parent + element.name;
    requireFormat(element.type === 1 || element.type === 2, 'Invalid compound document storage object.');
    working.push({ index: element.left, parent, depth }, { index: element.right, parent, depth });
    if (element.type === 1) working.push({ index: element.child, parent: path + '/', depth: depth + 1 });
    else {
      requireFormat(!names.has(path), 'Duplicate compound document stream.');
      names.set(path, element);
    }
  }

  let miniData, miniFat;
  return {
    paths: [...names.keys()].sort(),
    read(path, maximum) {
      const entry = names.get(path);
      if (!entry) return null;
      requireFormat(entry.length <= maximum, 'A project stream exceeds the supported size.');
      if (!entry.length) return new Uint8Array();
      if (entry.length >= 4096) return chain(entry.first, fat, sector, size, entry.length, Math.ceil(maximum / size) * size);
      if (!miniData) {
        requireFormat(u32(64) <= sectorCount && root.length > 0, 'Invalid compound document mini stream.');
        const minifat = chain(u32(60), fat, sector, size, u32(64) * size, bytes.length);
        const view = viewOf(minifat);
        miniFat = Uint32Array.from({ length: minifat.length / 4 }, (_, index) => view.getUint32(index * 4, true));
        miniData = chain(root.first, fat, sector, size, root.length, bytes.length);
      }
      return chain(entry.first, miniFat, index => {
        requireFormat((index + 1) * 64 <= miniData.length, 'Invalid compound document mini sector.');
        return miniData.subarray(index * 64, (index + 1) * 64);
      }, 64, entry.length, Math.ceil(maximum / 64) * 64);
    },
  };
}
