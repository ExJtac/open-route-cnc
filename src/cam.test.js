import test from 'node:test';
import assert from 'node:assert/strict';
import { planJob } from './cam.js';
import { outputFiles } from './post.js';
import { bounds, rectangle, pt } from './geometry.js';
import { demoProject, encodeProject, makeOperation, newProject, shape, validateProject } from './project.js';
import { importDxf } from './exchange.js';

const fixture = (kind, points = rectangle(30, 30, 30, 20), project = newProject()) => {
  const item = shape('Workpiece', points, true);
  project.shapes = [item];
  project.operations = [makeOperation(kind, [item.id], project)];
  return project;
};
const approx = (actual, expected, tolerance = 0.002) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} differs from ${expected}`);

test('the demo completes every enabled operation and round-trips its portable project', () => {
  const original = demoProject();
  const reopened = validateProject(JSON.parse(encodeProject(original)));
  assert.deepEqual(reopened, original);
  const plan = planJob(reopened);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.operations.length, 4);
  assert.ok(plan.moves > 2000);
  assert.match(plan.notes[0], /already been cleared/);
});

test('outside profiles offset by cutter radius and tabs hold material on the final pass', () => {
  const project = fixture('profile');
  Object.assign(project.operations[0], { depth: 15, tabs: true, tabHeight: 2, tabWidth: 8 });
  const { operations, blockers } = planJob(project);
  assert.deepEqual(blockers, []);
  const cuts = operations[0].moves.filter(m => m.type === 'cut');
  const b = bounds(cuts);
  approx(b.left, 30 - 3.175 / 2);
  approx(b.right, 60 + 3.175 / 2);
  const final = cuts.findIndex(move => move.z === -15);
  assert.ok(final > 0);
  assert.ok(cuts.slice(final).filter(move => move.z === -13).length >= 8);
  assert.equal(Math.min(...cuts.map(m => m.z)), -15);
});

test('nested outlines reverse profile compensation and cut inner edges first', () => {
  const project = fixture('profile');
  const hole = shape('Hole', rectangle(40, 35, 10, 10), true);
  project.shapes.push(hole);
  project.operations[0].shapeIds.push(hole.id);
  const { operations, blockers } = planJob(project);
  assert.deepEqual(blockers, []);
  const moves = operations[0].moves;
  const rapid = moves.findIndex((m, i) => i > 0 && m.type === 'rapid');
  const b = bounds(moves.slice(0, rapid));
  approx(b.left, 40 + 3.175 / 2);
  approx(b.right, 50 - 3.175 / 2);
});

test('pocket moves preserve the cutter-radius boundary around an island', () => {
  const p = fixture('pocket', rectangle(25, 25, 70, 50));
  const island = shape('Island', rectangle(45, 40, 20, 15), true);
  p.shapes.push(island);
  p.operations[0].shapeIds.push(island.id);
  const result = planJob(p);
  assert.deepEqual(result.blockers, []);
  for (const m of result.operations[0].moves.filter(m => m.type === 'cut')) {
    assert.ok(!(m.x > 45 && m.x < 65 && m.y > 40 && m.y < 55));
  }
});

test('V-carving a square has an exact medial depth for a 90 degree cutter', () => {
  const p = fixture('vcarve', rectangle(40, 40, 8, 8));
  Object.assign(p.tools[1], { diameter: 10, angle: 90 });
  p.operations[0].depth = 4;
  const result = planJob(p);
  assert.deepEqual(result.blockers, []);
  const cuts = result.operations[0].moves.filter(m => m.type === 'cut');
  const deepest = cuts.reduce((a, b) => a.z < b.z ? a : b);
  approx(deepest.x, 44); approx(deepest.y, 44); approx(deepest.z, -4);
  assert.ok(cuts.some(m => m.z === 0));
  p.operations[0].depth = 3;
  assert.match(planJob(p).blockers[0], /deeper cut/);
});

test('drilling uses center positions and explicit pecks with vertical clearance', () => {
  const p = fixture('drill');
  p.operations[0].depth = 3;
  const result = planJob(p);
  assert.deepEqual(result.blockers, []);
  const moves = result.operations[0].moves;
  assert.deepEqual(moves.filter(m => m.type === 'cut').map(m => m.z), [-1, -2, -3]);
  assert.ok(moves.every(m => m.x === 45 && m.y === 40));
  assert.equal(moves.at(-1).z, p.stock.clearance);
});

test('envelope and clamp conflicts fail export before any G-code is returned', () => {
  const p = fixture('profile');
  p.clamps.push({ id: 'clamp', name: 'Clamp A', x: 40, y: 25, width: 15, height: 10, z: 4 });
  const collision = planJob(p);
  assert.match(collision.blockers[0], /intersect Clamp A/);
  assert.throws(() => outputFiles(collision), /Resolve all/);
  p.clamps[0].z = 8;
  assert.match(planJob(p).blockers[0], /tallest keep-out/);
  p.machine.width = 50;
  assert.match(planJob(p).blockers[0], /XY work envelope/);
});

test('LinuxCNC inch post centers G54 and raises Z before XY travel', () => {
  const p = fixture('engrave', [pt(25.4, 50.8), pt(76.2, 50.8), pt(76.2, 76.2)]);
  p.stock.width = 152.4; p.stock.height = 152.4; p.stock.origin = 'center';
  Object.assign(p.machine, { post: 'linuxcnc', units: 'in', spindle: 'controlled' });
  const [file] = outputFiles(planJob(p));
  assert.match(file.name, /\.ngc$/);
  assert.match(file.text, /G20\nG17 G40 G49 G54 G90 G94\nG80 G61\nG92.1\nM5\nG0 Z0.23622\nM3 S16000\nG4 P2.000\nG0 X-2.00000 Y-1.00000/);
  assert.match(file.text, /G0 Z0.23622\nM5\nM2\n$/);
});

test('project validation rejects missing vector references, invalid points, and wrong versions', () => {
  const project = fixture('engrave');
  const original = structuredClone(project);
  project.operations[0].shapeIds.push('missing');
  assert.throws(() => validateProject(project), /missing operation vector/);
  original.shapes[0].points[0].x = Infinity;
  assert.throws(() => validateProject(original), /point X/);
  assert.throws(() => validateProject({ ...original, version: 8 }), /version/);
});

function dxf(entities, unit = 4) {
  return `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n${unit}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}\n0\nENDSEC\n0\nEOF\n`;
}

test('planar DXF import scales inches, and fails transactionally on mixed geometry', () => {
  const circle = '0\nCIRCLE\n10\n2\n20\n3\n30\n0\n40\n1';
  const result = importDxf(dxf(circle, 1));
  assert.equal(result.shapes[0].closed, true);
  const b = bounds(result.shapes[0].points);
  approx(b.right, 76.2);
  approx(b.left, 25.4, 0.04);
  const unsupported = '0\nSPLINE\n70\n0';
  assert.throws(() => importDxf(dxf(circle + '\n' + unsupported)), /SPLINE/);
  assert.throws(() => importDxf(dxf(circle.replace('30\n0', '30\n1'))), /nonzero Z/);
});

test('MASSO G3 keeps controller tool offsets and encodes milliseconds', () => {
  const project = fixture('engrave');
  Object.assign(project.machine, { post: 'masso', spindle: 'controlled', spinUp: 1.25 });
  const [file] = outputFiles(planJob(project));
  assert.match(file.name, /\.nc$/);
  assert.match(file.text, /G17 G40 G54 G69 G80 G90 G94\nG92\.1/);
  assert.match(file.text, /M3 S16000\nG4 P1250\nG0 X/);
  assert.match(file.text, /G0 Z6\.0000\nM5\nM30\n$/);
  assert.doesNotMatch(file.text, /\bG49\b|\bG61\b|\bM6\b/);
});

test('Mach3 Mill selects its controller-dependent dwell mode and resets scaling', () => {
  const project = fixture('engrave');
  Object.assign(project.machine, { post: 'mach3', spindle: 'controlled', spinUp: 1.25 });
  const filesInSeconds = outputFiles(planJob(project));
  assert.match(filesInSeconds[0].name, /\.tap$/);
  assert.match(filesInSeconds[0].text, /G15 G17 G40 G49 G50 G54 G69 G80 G90 G94\nG61/);
  assert.match(filesInSeconds[0].text, /G4 P1\.250\n/);
  project.machine.mach3Dwell = 'ms';
  assert.match(outputFiles(planJob(project))[0].text, /G4 P1250\n/);
});

test('grblHAL and FluidNC use the documented Grbl-compatible motion subset', () => {
  const project = fixture('engrave');
  const [legacy] = outputFiles(planJob(project));
  for (const post of ['grblhal', 'fluidnc']) {
    project.machine.post = post;
    assert.deepEqual(outputFiles(planJob(project)).map(({ name, text }) => ({ name, text })),
      [{ name: legacy.name, text: legacy.text }]);
  }
});
