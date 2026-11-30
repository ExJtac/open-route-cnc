import test from 'node:test';
import assert from 'node:assert/strict';
import { planJob } from '../cam.js';
import { makeOperation, newProject, reliefDemoProject, encodeProject, shape, validateProject } from '../project.js';
import { outputFiles } from '../post.js';
import { pt, rectangle } from '../geometry.js';
import { importStl } from './model.js';
import { prepareSurface, SURFACE_MARGIN } from './surface.js';

const close = (actual, expected, tolerance = 0.002) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const rampFaces = [
  [0, 0, 0, 1, 0, 1, 1, 1, 1],
  [0, 0, 0, 1, 1, 1, 0, 1, 0],
];
const rampModel = ({ topDepth = 0.5 } = {}) => ({ name: 'Ramp', x: 10, y: 10, width: 20, aspect: 1, topDepth, depth: 8, facets: rampFaces });
const stock = newProject().stock;
const asciiStl = faces => {
  const text = ['solid test', ...faces.flatMap(f => ['facet normal 0 0 1', 'outer loop',
    ...[0, 3, 6].map(i => `vertex ${f.slice(i, i + 3).join(' ')}`), 'endloop', 'endfacet']), 'endsolid test'].join('\n');
  return new TextEncoder().encode(text).buffer;
};

test('STL scale and placement retain bounds, accept a binary solid header, and reject malformed files', () => {
  const triangles = rampFaces.map(face => face.map((v, i) => (v * [40, 20, 6][i % 3]) - 10));
  const ascii = importStl(asciiStl(triangles), 'relief.stl', stock);
  assert.equal(ascii.width, 40);
  assert.equal(ascii.aspect, 0.5);
  assert.equal(ascii.depth, 6);
  const binary = new Uint8Array(84 + triangles.length * 50);
  binary.set(new TextEncoder().encode('solid binary example'));
  const view = new DataView(binary.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((face, i) => face.forEach((value, j) => view.setFloat32(96 + i * 50 + j * 4, value, true)));
  assert.deepEqual(importStl(binary.buffer, 'relief.stl', stock), ascii);
  view.setFloat32(96, NaN, true);
  assert.throws(() => importStl(binary.buffer, 'bad.stl', stock), /non-finite coordinate/);
  assert.throws(() => importStl(asciiStl([]), 'empty.stl', stock), /no triangles/);
  assert.throws(() => importStl(asciiStl([[0, 0, 0, 1, 1, 0, 0, 0, 1]]), 'wall.stl', stock), /no surface visible/);
});

test('the upper projection finds the highest face regardless of winding or an underlying shell', () => {
  const top = rampModel();
  const lower = rampFaces.map(([ax, ay, az, bx, by, bz, cx, cy, cz]) =>
    [ax, ay, az * 0.5, cx, cy, cz * 0.5, bx, by, bz * 0.5]);
  top.facets = [...rampFaces, ...lower];
  const surface = prepareSurface(top);
  close(surface.heightAt(20, 20), -4.5);
  assert.equal(surface.heightAt(0, 0), null);
  assert.equal(surface.floor, -8.5);
});

test('continuous flat and ball compensation match an analytical plane on both raster axes', () => {
  const surface = prepareSurface(rampModel());
  const radius = 2;
  const slope = 0.4;
  const zAt = x => -8.5 + slope * (x - 10);
  const cases = [
    [{ x: 17, y: 17 }, { x: 21, y: 17 }, 21],
    [{ x: 20, y: 15 }, { x: 20, y: 25 }, 20],
  ];
  for (const [a, b, x] of cases) {
    const flat = surface.sweptHeight(a, b, radius, false, () => {});
    const ball = surface.sweptHeight(a, b, radius, true, () => {});
    close(flat, zAt(x) + slope * radius + SURFACE_MARGIN);
    close(ball, zAt(x) + radius * (Math.hypot(1, slope) - 1) + SURFACE_MARGIN);
    assert.ok(ball < flat);
  }
});

test('a feature between cut samples participates in the cutter sweep even when both endpoints miss it', () => {
  const model = rampModel({ topDepth: 0 });
  model.facets = [[0.44, 0.42, 0, 0.56, 0.42, 0, 0.5, 0.5, 1]];
  const surface = prepareSurface(model);
  const a = { x: 13, y: 20 }, b = { x: 27, y: 20 };
  for (const ball of [false, true]) {
    const maximum = surface.sweptHeight(a, b, 0.75, ball, () => {});
    assert.ok(maximum > -0.01);
    assert.ok(surface.sweptHeight(a, a, 0.75, ball, () => {}) < -7);
    assert.ok(surface.sweptHeight(b, b, 0.75, ball, () => {}) < -7);
  }
});

test('sample relief routes rough and finish, leaves stock for finishing, and posts variable Z', () => {
  const project = reliefDemoProject();
  const roundTrip = validateProject(JSON.parse(encodeProject(project)));
  assert.deepEqual(roundTrip, validateProject(project));
  const plan = planJob(roundTrip);
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.operations.map(op => op.tool.kind), ['flat', 'ball']);
  const [rough, finish] = plan.operations;
  const deepest = path => path.moves.reduce((min, move) => Math.min(min, move.z), 0);
  close(deepest(rough) - deepest(finish), 0.3);
  assert.ok(finish.moves.some((move, i) => {
    const prior = finish.moves[i - 1];
    return move.type === 'cut' && prior?.type === 'cut' && move.z !== prior.z && move.y !== prior.y;
  }));
  assert.ok(finish.moves.every(move => move.type !== 'rapid' || move.z === project.stock.clearance));
  const files = outputFiles(plan);
  assert.match(files[1].text, /G1 X[\d.]+ Y[\d.]+ Z-[\d.]+ F[\d.]+/);
});

test('a flat-surface scallop target sets the actual finishing row spacing without changing roughing', () => {
  const project = reliefDemoProject();
  const [rough, finish] = project.operations;
  const ordinary = planJob(project);
  finish.scallopHeight = 0.014;
  const persisted = JSON.parse(encodeProject(project));
  assert.equal(persisted.operations[1].scallopHeight, 0.014);
  const finer = planJob(persisted);
  assert.deepEqual(finer.blockers, []);
  assert.deepEqual(finer.operations[0].moves, ordinary.operations[0].moves);
  assert.equal(finer.operations[0].operation.id, rough.id);
  const path = finer.operations[1];
  const x = [...new Set(path.moves.filter(move => move.type === 'rapid').map(move => move.x))].sort((a, b) => a - b);
  const spacing = Math.max(...x.slice(1).map((value, index) => value - x[index]));
  close(spacing, path.rasterSpacing, 1e-10);
  const radius = path.tool.diameter / 2;
  const scallop = radius - Math.sqrt(radius ** 2 - (spacing / 2) ** 2);
  assert.ok(scallop <= finish.scallopHeight);
  assert.ok(path.rasterSpacing < ordinary.operations[1].rasterSpacing);
  assert.ok(path.moves.length > ordinary.operations[1].moves.length);

  finish.scallopHeight = 0.05;
  assert.deepEqual(planJob(project).operations[1].moves, ordinary.operations[1].moves);
  finish.scallopHeight = 1e-9;
  assert.match(planJob(project).blockers[0], /scallop target/);
  project.version = 4;
  delete finish.scallopHeight;
  assert.deepEqual(planJob(project).operations[1].moves, ordinary.operations[1].moves);
});

test('relief tool type, stock depth, margin, and clamp violations disable export', () => {
  const wrongTool = reliefDemoProject();
  wrongTool.operations[1].toolId = 'flat-3';
  assert.match(planJob(wrongTool).blockers.join(), /tool type/);
  const shallowStock = reliefDemoProject();
  shallowStock.stock.thickness = 3;
  assert.match(planJob(shallowStock).blockers.join(), /stock thickness/);
  const largeMargin = reliefDemoProject();
  largeMargin.operations[0].margin = 20;
  assert.match(planJob(largeMargin).blockers.join(), /margin and cutter do not fit/);
  const clamp = reliefDemoProject();
  clamp.clamps.push({ id: 'fixture', name: 'Test clamp', x: 12, y: 12, z: 3, width: 8, height: 8 });
  const blocked = planJob(clamp);
  assert.match(blocked.blockers.join(), /intersect Test clamp/);
  assert.throws(() => outputFiles(blocked), /Resolve all toolpath checks/);
});

test('legacy version 1 projects load without a relief and retain 2D operations', () => {
  const fixture = newProject();
  fixture.version = 1;
  delete fixture.relief;
  delete fixture.machine.mach3Dwell;
  const result = validateProject(fixture);
  assert.equal(result.version, 7);
  assert.equal(result.relief, null);
  assert.equal(result.machine.mach3Dwell, 's');
});

test('selected 3D machining boundaries constrain the cutter in both directions and preserve holes', () => {
  const project = newProject();
  project.stock = { ...project.stock, width: 40, height: 38 };
  project.relief = rampModel();
  const outer = shape('Machining window', rectangle(12, 12, 16, 16), true);
  const hole = shape('Untouched area', rectangle(17, 17, 4, 5), true);
  project.shapes = [outer, hole];
  const finish = makeOperation('finish3d', [outer.id, hole.id], project);
  finish.boundaryAllowance = 0.2;
  project.operations = [finish];
  assert.equal(finish.boundary, 'vectors');
  const tool = project.tools.find(t => t.id === finish.toolId);
  const clearance = tool.diameter / 2 + finish.boundaryAllowance;
  for (const axis of ['x', 'y']) {
    finish.rasterAxis = axis;
    const plan = planJob(project);
    assert.deepEqual(plan.blockers, []);
    assert.ok(plan.operations[0].region.polygons.length > 1);
    const { moves } = plan.operations[0];
    for (let i = 1; i < moves.length; i++) {
      const m = moves[i], prev = moves[i - 1];
      if (m.type !== 'cut') continue;
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const x = prev.x + (m.x - prev.x) * t;
        const y = prev.y + (m.y - prev.y) * t;
        assert.ok(Math.min(x - 12, 28 - x, y - 12, 28 - y) >= clearance);
        assert.ok(Math.hypot(Math.max(17 - x, x - 21, 0), Math.max(17 - y, y - 22, 0)) >= clearance);
      }
    }
  }
  finish.boundary = 'stock';
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const { region } = plan.operations[0];
  close(region.left, tool.diameter / 2 + 0.004);
  close(region.right, project.stock.width - tool.diameter / 2 - 0.004);
});

test('a relief cannot be planned against an open vector boundary', () => {
  const project = reliefDemoProject();
  const line = shape('Open', [pt(25, 25), pt(40, 37)], false);
  project.shapes = [line];
  project.operations = [makeOperation('finish3d', [line.id], project)];
  assert.match(planJob(project).blockers[0], /Assign closed vectors/);
});
