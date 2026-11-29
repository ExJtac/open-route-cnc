import { bounds, bulgeArc, cleanPoints, dist, MAX_VERTICES, pt, SCALE } from '../geometry.js';
import { MAX_PROJECT_POINTS, MAX_SHAPES } from '../project.js';

const encoder = new TextEncoder();
const unicode = new TextDecoder('utf-16le', { fatal: true });
const ascii = new TextDecoder();
const declaration = name => Uint8Array.of(255, 255, 1, 0, name.length, 0, ...encoder.encode(name));
const layerClass = declaration('vcCadLayer');
const contourClass = declaration('vcCadContour');
const sheetClass = declaration('vcCadSheet');
const versionName = encoder.encode('Vectric__Version');
const previewLayer = Uint8Array.of(0x43, 0x72, 0x66, 0x85, 0x02, 0x13, 0x85, 0x4a, 0xb3, 0xac, 0xc7, 0xbf, 0x39, 0xb3, 0x32, 0xec);
const tolerance = 1 / SCALE;

const matches = (bytes, offset, expected) => expected.every((value, index) => bytes[offset + index] === value);

function wideString(bytes, offset, limit) {
  const count = bytes[offset + 3];
  const end = offset + 4 + 2 * count;
  if (!matches(bytes, offset, [255, 254, 255]) || !count || count === 255 || end > limit) return null;
  try {
    return { value: unicode.decode(bytes.subarray(offset + 4, end)), end };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return null;
  }
}

function versionRecord(bytes, view, offset) {
  return view.getUint32(offset, true) === 16 && matches(bytes, offset + 4, versionName) &&
    view.getUint32(offset + 20, true) === 1 && view.getUint32(offset + 24, true) === 36 &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(ascii.decode(bytes.subarray(offset + 28, offset + 64)));
}

function readLayout(bytes, view, material, scale) {
  const size = bytes.length;
  const u32 = offset => view.getUint32(offset, true);
  const f64 = offset => view.getFloat64(offset, true);
  if (size < 100 || u32(0) !== 2 || u32(4) !== 5 || !matches(bytes, 12, layerClass)) return null;
  const layerCount = u32(8);
  const first = 12 + layerClass.length;
  const readLayer = (start, body) => {
    if (body + 38 > size || u32(body) !== 4) return null;
    const name = wideString(bytes, body + 20, size - 14);
    if (!name || /[\x00-\x1f]/u.test(name.value)) return null;
    const id = bytes.subarray(body + 4, body + 20);
    if (!id.some(Boolean)) return null;
    return { start, id, name: name.value.trim(), objects: name.end + 14, count: u32(name.end + 10) };
  };
  const generated = readLayer(12, first);
  if (!generated || generated.name !== 'Toolpath Previews' || !matches(generated.id, 0, previewLayer)) return null;
  const layers = [generated];
  const layerIds = new Set([generated.id.join(',')]);
  let sheet = 0;
  for (let offset = generated.objects; offset + 6 <= size; offset++) {
    if (bytes[offset] === 1 && matches(bytes, offset, [1, 128, 4, 0, 0, 0]) &&
      matches(bytes, offset + 22, [255, 254, 255])) {
      const layer = readLayer(offset, offset + 2);
      if (!layer || layers.length >= layerCount) return null;
      const id = layer.id.join(',');
      if (layerIds.has(id)) return null;
      layerIds.add(id);
      layers.push(layer);
    }
    if (bytes[offset] === 255 && matches(bytes, offset, sheetClass)) {
      if (sheet) return null;
      sheet = offset;
    }
  }
  if (!sheet || layers.length !== layerCount || layers.at(-1).objects > sheet - 8 ||
    u32(sheet - 8) !== 2 || u32(sheet - 4) !== 1) return null;
  const body = sheet + sheetClass.length;
  if (body + 68 > size || u32(body) !== 3 || !versionRecord(bytes, view, body + 4)) return null;
  const name = wideString(bytes, body + 68, size - 46);
  if (!name || size - 64 < name.end + 46 || !versionRecord(bytes, view, size - 64) ||
    !matches(bytes, size - 36, bytes.subarray(body + 32, body + 68))) return null;
  const stock = name.end;
  if (u32(stock) !== 8 || bytes[stock + 4] !== Number(material.sourceUnits === 'mm') || bytes[stock + 5] !== 1 ||
    f64(stock + 6) !== 0 || f64(stock + 14) !== 0 ||
    -f64(stock + 22) * scale !== material.thickness || f64(stock + 30) * scale !== material.width ||
    f64(stock + 38) * scale !== material.height) return null;
  return layers.slice(1).map((layer, index) => ({ ...layer, limit: layers[index + 2]?.start ?? sheet - 8 }));
}

function readContour(bytes, view, offset, layer, scale) {
  const { limit } = layer;
  const u32 = position => view.getUint32(position, true);
  const f64 = position => view.getFloat64(position, true);
  if (offset + 36 > limit || u32(offset) !== 10 || !matches(bytes, offset + 20, layer.id)) return null;
  const ownId = bytes.subarray(offset + 4, offset + 20);
  if (!ownId.some(Boolean)) return null;
  let geometry = offset + 36 + 72 + 68;
  for (; geometry + 32 <= limit && geometry <= offset + 768; geometry++) {
    if (matches(bytes, geometry, [7, 128, 7, 0, 0, 0, 255, 255, 255, 255]) &&
      u32(geometry - 4) === 2 && versionRecord(bytes, view, geometry - 68)) break;
  }
  if (geometry + 32 > limit || geometry > offset + 768 ||
    !matches(bytes, geometry + 18, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])) return null;
  const count = u32(geometry + 28);
  let position = geometry + 32;
  if (!count || count > Math.floor((limit - position) / 61)) return null;

  // Coordinates in the supported line and arc records are already in sheet space.
  // The two publisher signs cover identity and uniform scale/translation matrices.
  const matrix = Array.from({ length: 9 }, (_, index) => f64(geometry - 140 + index * 8));
  let supported = matrix.every(Number.isFinite) && matrix[0] > 0 && matrix[0] === matrix[4] &&
    matrix[1] === 0 && matrix[3] === 0 && matrix[6] === 0 && matrix[7] === 0 && matrix[8] === 1 && count <= MAX_VERTICES;
  const points = [];
  for (let i = 0; i < count; i++) {
    const type = bytes[position];
    const length = type === 1 ? 69 : 61;
    if (type > 1 || position + length > limit || u32(position + 1) !== 2 ||
      u32(position + 5) !== 1 - type || u32(position + 57) !== 1) return null;
    if (supported) {
      const a = pt(f64(position + 9) * scale, f64(position + 17) * scale);
      const b = pt(f64(position + 33) * scale, f64(position + 41) * scale);
      const bulge = type === 1 ? f64(position + 61) : 0;
      supported = [a.x, a.y, b.x, b.y, bulge].every(Number.isFinite) &&
        f64(position + 25) === 0 && f64(position + 49) === 0 && (!i || dist(points.at(-1), a) < tolerance);
      if (supported) {
        try {
          const span = bulgeArc(a, b, bulge);
          if (!i) points.push(a);
          points.push(...span.slice(1, -1), b);
          supported = points.length <= MAX_VERTICES + 1;
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          supported = false;
        }
      }
    }
    position += length;
  }
  if (position + 26 > limit || !matches(bytes, position, ownId) || u32(position + 16) !== 0xffffffff) return null;
  const tabs = view.getUint16(position + 20, true);
  const end = position + 26 + tabs * 16;
  if (end > limit || u32(end - 4) !== 0) return null;
  const closed = supported && dist(points[0], points.at(-1)) < tolerance;
  return { end, closed, points: supported ? cleanPoints(points, closed) : [] };
}

export function readEditableContours(bytes, material) {
  if (!bytes || !material) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scale = material.sourceUnits === 'in' ? 25.4 : 1;
  const layers = readLayout(bytes, view, material, scale);
  if (!layers) return null;
  const shapes = [];
  let contourTag, declared = false, skipped = 0, totalPoints = 0;
  for (const layer of layers) {
    let position = layer.objects;
    if (layer.count > Math.floor((layer.limit - position) / 2)) return null;
    for (let index = 0; index < layer.count; index++) {
      const literal = matches(bytes, position, contourClass);
      const tag = position + 2 <= layer.limit ? view.getUint16(position, true) : 0;
      const classReference = declared && tag > 0x8000 && tag < 0xffff && (contourTag === undefined || contourTag === tag);
      const record = literal || classReference
        ? readContour(bytes, view, position + (literal ? contourClass.length : 2), layer, scale) : null;
      // Unknown objects can contain nested contours with their own placement. The next
      // typed layer supplies a separate entry point without guessing a record boundary.
      if (!record) {
        skipped += layer.count - index;
        break;
      }
      if (literal) declared = true;
      else contourTag = tag;
      position = record.end;
      const { points, closed } = record;
      const box = bounds(points);
      if (points.length < (closed ? 3 : 2) || points.length > MAX_VERTICES || shapes.length >= MAX_SHAPES ||
        totalPoints + points.length > MAX_PROJECT_POINTS || box.left < -tolerance || box.bottom < -tolerance ||
        box.right > material.width + tolerance || box.top > material.height + tolerance) {
        skipped++;
        continue;
      }
      totalPoints += points.length;
      const name = `${(layer.name || 'Contour').slice(0, 85)} · ${index + 1}`;
      shapes.push({ name, points, closed });
    }
  }
  return { shapes, skipped };
}
