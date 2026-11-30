import { Font, Glyph, Path } from 'opentype.js/dist/opentype.mjs';

export function fixtureFont() {
  const glyph = new Path();
  glyph.moveTo(0, 0);
  glyph.lineTo(700, 0);
  glyph.lineTo(700, 700);
  glyph.lineTo(0, 700);
  glyph.close();
  glyph.moveTo(200, 200);
  glyph.lineTo(200, 500);
  glyph.lineTo(500, 500);
  glyph.lineTo(500, 200);
  glyph.close();
  return new Font({
    familyName: 'Fixture Outline', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200,
    glyphs: [new Glyph({ name: '.notdef', advanceWidth: 500, path: new Path() }),
      new Glyph({ name: 'O', unicode: 79, advanceWidth: 800, path: glyph })],
  }).toArrayBuffer();
}
