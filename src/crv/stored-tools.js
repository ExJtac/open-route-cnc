import { declaration, matches } from './archive.js';

const toolClasses = [
  { tag: declaration('mcBallNoseTool'), number: 0, kind: 'ball' },
  { tag: declaration('mcEndMillTool'), number: 1, kind: 'flat' },
  { tag: declaration('mcVBitTool'), number: 3, kind: 'vbit' },
];
const nameDecoder = new TextDecoder('windows-1252');
const valid = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

export function readHeaderTool(bytes, view, start, limit, selectionOffset, firstClass) {
  const declared = toolClasses.find(candidate => matches(bytes, start, candidate.tag));
  if (start + 2 > limit) return null;
  // The observed V12.0 headers reference the first declared tool class as 0x8007.
  const toolClass = declared ?? (view.getUint16(start, true) === 0x8007 ? firstClass : null);
  if (!toolClass) return null;

  const body = start + (declared?.tag.length ?? 2);
  const u32 = offset => view.getUint32(offset, true);
  const f64 = offset => view.getFloat64(offset, true);
  if (body + 77 > limit || u32(body) !== 2 || u32(body + 4) !== toolClass.number || u32(body + 16) !== 7) return null;
  const unit = bytes[body + 20], length = u32(body + 73), nameStart = body + 77, nameEnd = nameStart + length;
  if (unit > 1 || length < 2 || length > 101 || nameEnd + 20 > limit || bytes[nameEnd - 1] !== 0 ||
    u32(nameEnd + 8) !== 1 || u32(nameEnd + 12) !== 1) return null;
  const name = nameDecoder.decode(bytes.subarray(nameStart, nameEnd - 1)).trim();
  if (!name || /[\x00-\x1f\x7f\ufffd]/u.test(name)) return null;

  const scale = unit === 1 ? 1 : 25.4;
  const diameter = f64(body + 21) * scale, stepdown = f64(body + 29) * scale, stepover = f64(body + 37) * scale;
  const rpm = u32(body + 65);
  if (!valid(diameter, 0.1, 100) || !valid(stepdown, 0.01, 250) || !valid(stepover, 0.01, 100) || !valid(rpm, 1, 100000)) return null;

  let angle = 60;
  if (toolClass.kind === 'vbit') {
    // The V-bit angle precedes the position record and typed selection in this header.
    if (selectionOffset === undefined || selectionOffset - 49 < nameEnd || u32(selectionOffset - 49) !== 1 ||
      u32(selectionOffset - 37) !== 3 || bytes[selectionOffset - 33] > 1) return null;
    angle = f64(selectionOffset - 45);
    if (!valid(angle, 1, 170)) return null;
  }

  const rateUnits = u32(body + 61);
  // The publisher's G21 programs independently confirm code 4 is inch/min.
  const cut = f64(body + 45) * 25.4, down = f64(body + 53) * 25.4;
  const verifiedRates = rateUnits === 4 && valid(cut, 1, 100000) && valid(down, 1, 100000);
  return { declared, tool: { name, kind: toolClass.kind, diameter, angle, stepdown, stepover, rpm,
    feed: verifiedRates ? cut : null, plunge: verifiedRates ? down : null } };
}
