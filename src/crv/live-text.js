import { declaration, matches, readParameter, versionRecord } from './archive.js';

export const textClass = declaration('txtBlock');
const lineClass = declaration('txtLine');
const baseClass = declaration('txtBaseCurve');
const arcClass = declaration('txtArcText');

function textFooter(bytes, view, start, limit) {
  const u32 = index => view.getUint32(index, true);
  // The observed text block ends with a base curve and an arc-text descriptor.
  // The archived glyphs between the header and that footer are position-independent.
  for (let place = start; place + 373 <= limit; place++) {
    if (bytes[place] !== 255 || !matches(bytes, place, baseClass)) continue;
    const base = place + baseClass.length;
    const arcTag = base + 272;
    const arc = arcTag + arcClass.length;
    const end = arc + 67;
    if (end > limit || u32(base) !== 1 || !matches(bytes, base + 4, [7, 128, 7, 0, 0, 0, 255, 255, 255, 255]) ||
      u32(base + 32) !== 1 || !matches(bytes, base + 36, [0, 2, 0, 0, 0, 1, 0, 0, 0]) ||
      u32(base + 93) !== 1 || !matches(bytes, arcTag, arcClass) || u32(arc) !== 1) continue;
    const coordinate = offset => view.getFloat64(base + offset, true);
    const x = coordinate(45), y = coordinate(53);
    const dx = coordinate(69) - x, dy = coordinate(77) - y;
    const baseline = [x, y, dx, dy].every(Number.isFinite) && Math.hypot(dx, dy) > 0
      ? { x, y, angle: Math.atan2(dy, dx) * 180 / Math.PI } : null;
    return { end, baseline };
  }
  return null;
}

export function readLiveText(bytes, view, start, limit, sheetId) {
  const u32 = index => view.getUint32(index, true);
  let offset = start + 70;
  if (offset + 2 > limit || view.getUint16(start + 60, true) <= 0x8000 || u32(start + 62) !== 1) return null;
  const count = u32(start + 66), tag = view.getUint16(offset, true);
  if (!count || count > Math.floor((limit - offset) / 11) || tag <= 0x8000 || tag === 0xffff) return null;
  const fields = new Map();
  for (let i = 0; i < count; i++) {
    const entry = readParameter(bytes, view, offset, limit, tag);
    if (!entry || !/^_txt(?:AL_|blk)/.test(entry.name) || fields.has(entry.name)) return null;
    fields.set(entry.name, entry);
    offset = entry.end;
  }
  const text = fields.get('_txtAL_Text'), font = fields.get('_txtAL_font_name'), curve = fields.get('_txtblkIsOnCurve');
  const schema = fields.get('_txtAL_Version');
  if (schema?.type !== 1 || schema.value !== 1 || text?.type !== 3 || !text.value || font?.type !== 3 || !font.value) return null;
  const side = offset + 20, sheet = side + 172, lines = sheet + 64;
  const supportedTail = curve?.type === 2 && curve.value === 0 && versionRecord(bytes, view, side, limit) &&
    versionRecord(bytes, view, sheet, limit) && matches(bytes, sheet + 28, sheetId) && lines + 8 <= limit &&
    lines + 12 + lineClass.length <= limit && u32(lines) === 6 && u32(lines + 4) === 1 &&
    matches(bytes, lines + 8, lineClass) && u32(lines + 8 + lineClass.length) === 2;
  const footer = supportedTail ? textFooter(bytes, view, lines + 8 + lineClass.length, limit) : null;
  const height = fields.get('_txtAL_height'), units = fields.get('_txtAL_InMM');
  const placement = footer?.baseline && height?.type === 0 && units?.type === 2 && height.value > 0
    ? { ...footer.baseline, height: height.value, inMM: units.value === 1 } : null;
  return { text: text.value, font: font.value, end: footer?.end ?? null, placement };
}
