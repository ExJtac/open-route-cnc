import { bounds, bulgeArc, cleanPoints, dist, flattenCubic, MAX_VERTICES, pt, SCALE } from '../geometry.js';
import { MAX_PROJECT_POINTS, MAX_SHAPES } from '../project.js';
import { archiveId, declaration, matches, versionRecord, wideString } from './archive.js';
import { readLiveText, textClass } from './live-text.js';

const layerClass = declaration('vcCadLayer');
const contourClass = declaration('vcCadContour');
const groupClass = declaration('vcCadObjectGroup');
const sheetClass = declaration('vcCadSheet');
const tabClass = declaration('vcToolpathTab');
const previewLayer = Uint8Array.of(0x43, 0x72, 0x66, 0x85, 0x02, 0x13, 0x85, 0x4a, 0xb3, 0xac, 0xc7, 0xbf, 0x39, 0xb3, 0x32, 0xec);
const tolerance = 1 / SCALE;
const spanSizes = [61, 69, 93];
const spanSchemas = [1, 0, 6];
const maxGroupDepth = 32;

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
    if (!name?.value || name.value.length > 254 || /[\x00-\x1f]/u.test(name.value)) return null;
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
  if (!name?.value || size - 64 < name.end + 46 || !versionRecord(bytes, view, size - 64) ||
    !matches(bytes, size - 36, bytes.subarray(body + 32, body + 68))) return null;
  const stock = name.end;
  if (u32(stock) !== 8 || bytes[stock + 4] !== Number(material.sourceUnits === 'mm') || bytes[stock + 5] !== 1 ||
    f64(stock + 6) !== 0 || f64(stock + 14) !== 0 ||
    -f64(stock + 22) * scale !== material.thickness || f64(stock + 30) * scale !== material.width ||
    f64(stock + 38) * scale !== material.height) return null;
  return { sheetId: bytes.subarray(body + 32, body + 68),
    layers: layers.slice(1).map((layer, index) => ({ ...layer, limit: layers[index + 2]?.start ?? sheet - 8 })) };
}

function readObjectId(bytes, view, offset, layer) {
  if (offset + 36 > layer.limit || view.getUint32(offset, true) !== 10 || !matches(bytes, offset + 20, layer.id)) return null;
  const id = bytes.subarray(offset + 4, offset + 20);
  return id.some(Boolean) ? id : null;
}

function sheetSpaceMatrix(view, offset) {
  // Verified contours store sheet coordinates even after a scale, translation or mirror.
  const matrix = Array.from({ length: 9 }, (_, index) => view.getFloat64(offset + index * 8, true));
  const xScale = Math.abs(matrix[0]), yScale = Math.abs(matrix[4]);
  return matrix.every(Number.isFinite) && xScale > 0 && Math.abs(xScale - yScale) <= xScale * 1e-12 &&
    matrix[1] === 0 && matrix[3] === 0 && matrix[6] === 0 && matrix[7] === 0 && matrix[8] === 1;
}

function readGroup(bytes, view, offset, layer, sheetId) {
  const end = offset + 326;
  const ownId = readObjectId(bytes, view, offset, layer);
  if (end > layer.limit || !ownId ||
    !versionRecord(bytes, view, offset + 82) || !sheetSpaceMatrix(view, offset + 182) ||
    !versionRecord(bytes, view, offset + 254) || !matches(bytes, offset + 282, sheetId) ||
    view.getUint32(offset + 318, true) !== 1) return null;
  const count = view.getUint32(offset + 322, true);
  if (count > Math.floor((layer.limit - end) / 2)) return null;
  return { end, count, originalId: archiveId(ownId) };
}

function objectClasses(bytes, view) {
  const declared = new Set(), references = new Map(), referenceIds = new Set();
  return {
    read(type, position, limit) {
      if (position + 2 > limit) return null;
      const tag = view.getUint16(position, true);
      if (tag === 0xffff && position + type.length <= limit && matches(bytes, position, type)) {
        return { body: position + type.length, tag };
      }
      if (tag <= 0x8000 || tag >= 0xffff || !declared.has(type)) return null;
      if (references.has(type) ? references.get(type) !== tag : referenceIds.has(tag)) return null;
      return { body: position + 2, tag };
    },
    confirm(type, tag) {
      if (tag === 0xffff) declared.add(type);
      else {
        references.set(type, tag);
        referenceIds.add(tag);
      }
    },
  };
}

function skipTabs(view, position, limit, spanCount, classes) {
  const end = position + 26 + view.getUint16(position + 20, true) * 16;
  if (end > limit) return null;
  const count = view.getUint32(end - 4, true);
  if (count > Math.floor((limit - end) / 22)) return null;
  position = end;
  for (let i = 0; i < count; i++) {
    const tag = classes.read(tabClass, position, limit);
    if (!tag || tag.body + 20 > limit) return null;
    const ratio = view.getFloat64(tag.body + 8, true);
    if (view.getUint32(tag.body, true) !== 1 || view.getUint32(tag.body + 4, true) >= spanCount ||
      !(ratio >= 0 && ratio <= 1) || view.getUint32(tag.body + 16, true) !== 1) return null;
    classes.confirm(tabClass, tag.tag);
    position = tag.body + 20;
  }
  return position;
}

function readContour(bytes, view, offset, layer, scale, classes) {
  const { limit } = layer;
  const u32 = position => view.getUint32(position, true);
  const f64 = position => view.getFloat64(position, true);
  const ownId = readObjectId(bytes, view, offset, layer);
  if (!ownId) return null;
  let geometry = offset + 36 + 72 + 68;
  for (; geometry + 32 <= limit && geometry <= offset + 768; geometry++) {
    if (matches(bytes, geometry, [7, 128, 7, 0, 0, 0]) && (u32(geometry + 6) === 0xffffffff || u32(geometry + 6) === 0) &&
      u32(geometry - 4) === 2 && versionRecord(bytes, view, geometry - 68)) break;
  }
  if (geometry + 32 > limit || geometry > offset + 768 ||
    !matches(bytes, geometry + 18, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])) return null;
  const count = u32(geometry + 28);
  let position = geometry + 32;
  if (!count || count > Math.floor((limit - position) / 61)) return null;
  let supported = sheetSpaceMatrix(view, geometry - 140) && count <= MAX_VERTICES;
  const points = [];
  const readPoint = index => pt(f64(index) * scale, f64(index + 8) * scale);
  const finite = point => Number.isFinite(point.x) && Number.isFinite(point.y);
  const push = point => {
    if (points.length >= MAX_VERTICES + 1 || !finite(point)) throw new Error('The contour exceeds the supported coordinates or point budget.');
    points.push(point);
  };
  for (let i = 0; i < count; i++) {
    const type = bytes[position];
    const length = spanSizes[type];
    if (!length || position + length > limit || u32(position + 1) !== 2 ||
      u32(position + 5) !== spanSchemas[type] || u32(position + 57) !== 1) return null;
    if (supported) {
      const a = readPoint(position + 9), b = readPoint(position + 33);
      supported = finite(a) && finite(b) &&
        f64(position + 25) === 0 && f64(position + 49) === 0 && (!i || dist(points.at(-1), a) < tolerance);
      if (supported) {
        try {
          if (!i) push(a);
          if (type === 2) {
            const c1 = readPoint(position + 61), c2 = readPoint(position + 77);
            if (!finite(c1) || !finite(c2)) throw new Error('A curve has invalid control points.');
            flattenCubic(a, c1, c2, b, push);
          } else {
            if (type === 1) bulgeArc(a, b, f64(position + 61)).slice(1, -1).forEach(push);
            push(b);
          }
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          supported = false;
        }
      }
    }
    position += length;
  }
  if (position + 26 > limit || !matches(bytes, position, ownId) || u32(position + 16) !== 0xffffffff) return null;
  const end = skipTabs(view, position, limit, count, classes);
  if (end === null) return null;
  const closed = supported && dist(points[0], points.at(-1)) < tolerance;
  return { end, closed, originalId: archiveId(ownId), points: supported ? cleanPoints(points, closed) : [] };
}

export function readEditableContours(bytes, material) {
  if (!bytes || !material) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scale = material.sourceUnits === 'in' ? 25.4 : 1;
  const layout = readLayout(bytes, view, material, scale);
  if (!layout) return null;
  const { layers, sheetId } = layout;
  const classes = objectClasses(bytes, view);
  const shapes = [], liveText = [], groups = [];
  let skipped = 0, totalPoints = 0;
  const visit = (layer, start, count, prefix, depth, sourceGroup) => {
    let position = start;
    for (let index = 0; index < count; index++) {
      const path = `${prefix}${index + 1}`;
      const groupTag = classes.read(groupClass, position, layer.limit);
      const group = groupTag && readGroup(bytes, view, groupTag.body, layer, sheetId);
      if (group && depth < maxGroupDepth) {
        classes.confirm(groupClass, groupTag.tag);
        const firstShape = shapes.length, omitted = skipped;
        position = visit(layer, group.end, group.count, `${path}.`, depth + 1, sourceGroup ?? `${layer.start}:${path}`);
        if (position === null) {
          skipped += count - index - 1;
          return null;
        }
        // A group selection means all its source members, including any nested groups.
        const members = skipped === omitted ? shapes.slice(firstShape).map(shape => shape.originalId) : [];
        groups.push({ originalId: group.originalId, members });
        continue;
      }
      const textTag = classes.read(textClass, position, layer.limit);
      const textId = textTag && readObjectId(bytes, view, textTag.body, layer);
      if (textId) {
        const text = readLiveText(bytes, view, textTag.body, layer.limit, sheetId);
        if (text) {
          const { end, placement, ...content } = text;
          classes.confirm(textClass, textTag.tag);
          const hasNext = end !== null && [contourClass, groupClass, textClass].some(type => {
            const next = classes.read(type, end, layer.limit);
            return next && readObjectId(bytes, view, next.body, layer);
          });
          const bounded = end !== null && (index === count - 1 || hasNext);
          const entry = { layer: layer.name, ...content, originalId: archiveId(textId) };
          if (bounded) {
            // Both the label and baseline must use a verified unit system.
            if (placement && placement.inMM === (scale === 1)) {
              const x = placement.x * scale, y = placement.y * scale, height = placement.height * scale;
              if (x >= -10000 && x <= 20000 && y >= -10000 && y <= 20000 && height >= 0.1 && height <= 10000) {
                entry.placement = { x, y, height, angle: placement.angle };
              }
            }
          }
          liveText.push(entry);
          if (bounded) {
            skipped++;
            position = end;
            continue;
          }
          skipped += count - index;
          return null;
        }
      }
      const contourTag = classes.read(contourClass, position, layer.limit);
      const record = contourTag && readContour(bytes, view, contourTag.body, layer, scale, classes);
      // Resume at the next typed layer when an object has no verified boundary.
      if (!record) {
        skipped += count - index;
        return null;
      }
      classes.confirm(contourClass, contourTag.tag);
      position = record.end;
      const { points, closed, originalId } = record;
      const box = bounds(points);
      if (points.length < (closed ? 3 : 2) || points.length > MAX_VERTICES || shapes.length >= MAX_SHAPES ||
        totalPoints + points.length > MAX_PROJECT_POINTS || box.left < -tolerance || box.bottom < -tolerance ||
        box.right > material.width + tolerance || box.top > material.height + tolerance) {
        skipped++;
        continue;
      }
      totalPoints += points.length;
      const name = `${(layer.name || 'Contour').slice(0, 85)} · ${path}`.slice(0, 100);
      shapes.push({ name, points, closed, originalId, ...(sourceGroup ? { sourceGroup } : {}) });
    }
    return position;
  };
  for (const layer of layers) {
    if (layer.count > Math.floor((layer.limit - layer.objects) / 2)) return null;
    visit(layer, layer.objects, layer.count, '', 0);
  }
  return { shapes, skipped, ...(liveText.length ? { liveText } : {}), ...(groups.length ? { groups } : {}) };
}
