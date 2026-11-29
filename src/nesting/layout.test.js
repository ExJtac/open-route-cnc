import test from 'node:test';
import assert from 'node:assert/strict';
import { bounds, edges, pt, rectangle, segmentDistance } from '../geometry.js';
import { makeOperation, newProject, shape } from '../project.js';
import { nestProject } from './layout.js';

const settings = { copies: 1, rotation: 0, gap: 1, border: 1, useHoles: false };

test('concave outlines interlock on a sheet where their bounding boxes cannot fit', () => {
  const project = newProject();
  project.stock = { ...project.stock, width: 28, height: 28 };
  const bracket = shape('L part', [pt(0, 0), pt(25, 0), pt(25, 7), pt(7, 7), pt(7, 25), pt(0, 25)], true);
  const square = shape('Square', rectangle(28, 0, 15, 15), true);
  project.shapes = [bracket, square];
  const layout = nestProject(project, [bracket.id, square.id], settings);
  assert.equal(layout.placed, 2);
  const [a, b] = layout.result.shapes;
  const ab = bounds(a.points), bb = bounds(b.points);
  assert.ok(ab.left < bb.right && bb.left < ab.right && ab.bottom < bb.top && bb.bottom < ab.top);
  for (const [start, stop] of edges(a.points)) {
    for (const [p, q] of edges(b.points)) assert.ok(segmentDistance(start, stop, p, q) >= 1);
  }
});

test('selected holes admit parts only when requested and the original project is preserved', () => {
  const project = newProject();
  project.stock = { ...project.stock, width: 28, height: 28 };
  const frame = shape('Frame', rectangle(0, 0, 25, 25), true);
  const hole = shape('Frame opening', rectangle(5, 5, 15, 15), true);
  const inset = shape('Tile', rectangle(28, 0, 8, 8), true);
  project.shapes = [frame, hole, inset];
  const selection = project.shapes.map(item => item.id);
  const before = JSON.stringify(project);
  assert.equal(nestProject(project, selection, settings).result, null);
  const layout = nestProject(project, selection, { ...settings, useHoles: true });
  assert.equal(layout.placed, 2);
  const opening = bounds(layout.result.shapes[1].points);
  const tile = bounds(layout.result.shapes[2].points);
  assert.ok(tile.left >= opening.left + 1 && tile.right <= opening.right - 1);
  assert.ok(tile.bottom >= opening.bottom + 1 && tile.top <= opening.top - 1);
  assert.equal(JSON.stringify(project), before);
});

test('rotation fits stock, keeps an inner engraving attached, and copies assigned operations', () => {
  const project = newProject();
  project.stock = { ...project.stock, width: 20, height: 51 };
  const panel = shape('Panel', rectangle(0, 0, 22, 7), true);
  const mark = shape('Mark', [pt(3, 2), pt(7, 2)], false);
  project.shapes = [panel, mark];
  project.operations = [makeOperation('profile', [panel.id], project), makeOperation('engrave', [mark.id], project)];
  assert.equal(nestProject(project, [panel.id], settings).placed, 0);
  const layout = nestProject(project, [panel.id], { ...settings, rotation: 90, copies: 2 });
  assert.equal(layout.placed, 2);
  assert.equal(layout.result.shapes.length, 4);
  assert.equal(layout.result.shapes[0].id, panel.id);
  assert.equal(layout.result.shapes[1].id, mark.id);
  const panelBounds = bounds(layout.result.shapes[0].points);
  const markBounds = bounds(layout.result.shapes[1].points);
  assert.ok(Math.abs(panelBounds.width - 7) < 1e-8);
  assert.ok(Math.abs(markBounds.height - 4) < 1e-8);
  assert.deepEqual(layout.result.operations.map(operation => operation.shapeIds.length), [2, 2]);
});

test('clamps and unselected work remain fixed when nesting', () => {
  const project = newProject();
  project.stock = { ...project.stock, width: 36, height: 20 };
  project.clamps = [{ id: 'hold', name: 'Clamp', x: 0, y: 0, width: 10, height: 20, z: 2 }];
  const part = shape('Part', rectangle(40, 40, 10, 9), true);
  const fixed = shape('Fixed', rectangle(25, 0, 8, 20), true);
  project.shapes = [part, fixed];
  const layout = nestProject(project, [part.id], settings);
  assert.equal(layout.placed, 1);
  const b = bounds(layout.result.shapes[0].points);
  assert.ok(b.left >= 11 && b.right <= 24);
  assert.deepEqual(layout.result.shapes[1], fixed);
});
