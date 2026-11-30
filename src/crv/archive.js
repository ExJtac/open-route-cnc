const encoder = new TextEncoder();
const unicode = new TextDecoder('utf-16le', { fatal: true });
const ascii = new TextDecoder();
const versionName = encoder.encode('Vectric__Version');

export const declaration = name => Uint8Array.of(255, 255, 1, 0, name.length, 0, ...encoder.encode(name));
export const matches = (bytes, offset, expected) => expected.every((value, index) => bytes[offset + index] === value);
export const archiveId = bytes => bytes.reduce((id, value) => id + value.toString(16).padStart(2, '0'), '');

export function wideString(bytes, offset, limit) {
  const shortLength = bytes[offset + 3];
  if (offset + 4 > limit || !matches(bytes, offset, [255, 254, 255])) return null;
  const start = offset + (shortLength === 255 ? 6 : 4);
  if (start > limit) return null;
  const length = shortLength === 255 ? bytes[offset + 4] | (bytes[offset + 5] << 8) : shortLength;
  const end = start + 2 * length;
  if (length === 65535 || end > limit) return null;
  try {
    return { value: unicode.decode(bytes.subarray(start, end)), end };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return null;
  }
}

export function versionRecord(bytes, view, offset, limit = bytes.length) {
  return offset + 64 <= limit && view.getUint32(offset, true) === 16 && matches(bytes, offset + 4, versionName) &&
    view.getUint32(offset + 20, true) === 1 && view.getUint32(offset + 24, true) === 36 &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(ascii.decode(bytes.subarray(offset + 28, offset + 64)));
}

export function readParameter(bytes, view, offset, limit, tag) {
  if (offset + 2 > limit || view.getUint16(offset, true) !== tag) return null;
  return readParameterBody(bytes, view, offset + 2, limit);
}

export function readParameterBody(bytes, view, offset, limit) {
  const u32 = index => view.getUint32(index, true);
  if (offset + 4 > limit || u32(offset) !== 2) return null;
  const name = wideString(bytes, offset + 4, limit - 4);
  if (!name?.value || name.value.length > 100) return null;
  const type = u32(name.end);
  const start = name.end + 4;
  if (type === 3) {
    const value = wideString(bytes, start, limit);
    return value ? { name: name.value, type, ...value } : null;
  }
  const length = [8, 4, 1][type];
  if (!length || start + length > limit) return null;
  const value = type === 0 ? view.getFloat64(start, true) : type === 1 ? view.getInt32(start, true) : bytes[start];
  if (!Number.isFinite(value) || (type === 2 && value > 1)) return null;
  return { name: name.value, type, value, end: start + length };
}
