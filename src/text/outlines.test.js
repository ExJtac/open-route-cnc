import assert from 'node:assert/strict';
import test from 'node:test';
import { bounds, nestedRings } from '../geometry.js';
import { encodeProject, newProject, validateProject } from '../project.js';
import { fixtureFont } from './fixture.js';
import { outlineText, readOutlineFont } from './outlines.js';

test('editable lettering preserves counters, millimeter cap height and ownership across a reload', () => {
  const font = readOutlineFont(fixtureFont());
  const item = { id: 'lettering', text: 'O', font: 'Fixture Serif', x: 40, y: 40, height: 8, angle: 90 };
  const project = { ...newProject(), texts: [item], shapes: outlineText(item, font) };
  const loaded = validateProject(JSON.parse(encodeProject(project)));
  assert.deepEqual(loaded.texts, [item]);
  assert.equal(loaded.shapes.length, 2);
  assert.ok(loaded.shapes.every(vector => vector.textId === item.id && vector.closed));
  const outer = bounds(loaded.shapes[0].points);
  assert.deepEqual([outer.left, outer.bottom, outer.width, outer.height], [32, 40, 8, 8]);
  assert.deepEqual(nestedRings(loaded.shapes).map(ring => ring.level).sort(), [0, 1]);
  assert.throws(() => outlineText({ ...item, text: 'X' }, font), /missing a character/);
  assert.throws(() => readOutlineFont(new ArrayBuffer(12)), /TTF or OTF/);
});
