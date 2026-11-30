import { parse } from 'opentype.js/dist/opentype.mjs';
import { cleanPoints, flattenCubic, MAX_VERTICES } from '../geometry.js';
import { MAX_PROJECT_POINTS, MAX_SHAPES, shape } from '../project.js';

export const MAX_FONT_BYTES = 8 * 1024 * 1024;

export function readOutlineFont(buffer) {
  if (buffer.byteLength < 12 || buffer.byteLength > MAX_FONT_BYTES) throw new Error('Choose a TTF or OTF font under 8 MiB.');
  const signature = new DataView(buffer).getUint32(0);
  if (signature !== 0x00010000 && signature !== 0x4f54544f) throw new Error('Choose a TTF or OTF outline font.');
  try {
    return parse(buffer);
  } catch {
    throw new Error('This font could not be read. Choose a different TTF or OTF font.');
  }
}

export function outlineText(item, font) {
  for (const char of item.text) {
    if (!/\s/u.test(char) && !font.charToGlyphIndex(char)) throw new Error('The selected font is missing a character used in this text.');
  }
  const { y1, y2 } = font.charToGlyph('H').getBoundingBox();
  const capHeight = font.tables.os2?.sCapHeight || (y2 - y1) || font.ascender;
  if (!(capHeight > 0)) throw new Error('The selected font has no usable height metrics.');
  const size = item.height * font.unitsPerEm / capHeight;
  const theta = item.angle * Math.PI / 180;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  const vectors = [];
  let total = 0;
  for (const [index, line] of item.text.split('\n').entries()) {
    const point = ({ x, y }) => ({ x, y: -(y + index * 1.35 * item.height) });
    let points = [], current;
    const push = p => {
      if (++total > MAX_PROJECT_POINTS || points.length >= MAX_VERTICES) throw new Error('The text outlines are too complex. Split the text into shorter blocks.');
      points.push(p);
    };
    // CFF closes each outline at the next moveto or at the end of the glyph.
    const close = () => {
      const ring = cleanPoints(points, true);
      points = [];
      if (ring.length < 3) return;
      if (vectors.length >= MAX_SHAPES) throw new Error('The text has too many contours. Split it into shorter blocks.');
      const placed = ring.map(({ x, y }) => ({ x: item.x + x * cos - y * sin, y: item.y + x * sin + y * cos }));
      const name = item.text.replace(/\s+/gu, ' ').slice(0, 84).trim();
      vectors.push({ ...shape(`${name} · ${vectors.length + 1}`, placed, true), textId: item.id });
    };
    for (const cmd of font.getPath(line, 0, 0, size, { features: false }).commands) {
      const end = point(cmd);
      if (cmd.type === 'M') {
        close();
        push(end);
      } else if (cmd.type === 'L') {
        push(end);
      } else if (cmd.type === 'Q' || cmd.type === 'C') {
        const a = point({ x: cmd.x1, y: cmd.y1 });
        const b = cmd.type === 'C' ? point({ x: cmd.x2, y: cmd.y2 }) : toward(end, a);
        flattenCubic(current, cmd.type === 'C' ? a : toward(current, a), b, end, push);
      } else if (cmd.type === 'Z') {
        close();
      } else {
        throw new Error('The font contains an unsupported outline segment.');
      }
      current = end;
    }
    close();
  }
  if (!vectors.length) throw new Error('Enter text that produces at least one outline.');
  return vectors;
}

function toward(end, control) {
  return { x: (end.x + 2 * control.x) / 3, y: (end.y + 2 * control.y) / 3 };
}
