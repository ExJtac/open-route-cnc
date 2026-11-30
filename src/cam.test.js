import test from 'node:test';
import assert from 'node:assert/strict';
import { planJob } from './cam.js';
import { canCombineToolpaths, outputFiles } from './post.js';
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

test('same-tool export combines only adjacent enabled toolpaths and keeps independent program boundaries', () => {
  const project = demoProject();
  project.machine.spindle = 'controlled';
  project.machine.spinUp = 1.5;
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  assert.equal(canCombineToolpaths(plan), true);
  const separate = outputFiles(plan);
  const files = outputFiles(plan, { combineAdjacent: true });
  assert.deepEqual(files.map(file => file.name), [separate[0].name, 'contour-tray-02-03-60-v-bit.nc', separate[3].name]);
  assert.deepEqual(files[0], separate[0]);
  assert.deepEqual(files[2], separate[3]);
  const code = files[1].text;
  assert.deepEqual(code.match(/^M[235][^\n]*$/gm), ['M5', 'M3 S16000', 'M5', 'M2']);
  assert.equal(code.match(/^G4 P1\.500$/gm).length, 1);
  assert.match(code, /\(02 Engrave contour lines\)[\s\S]+G0 Z6\.0000\n\(03 Carve makers mark\)\nG0 X/);
  const cutLines = text => text.match(/^G1 .+$/gm);
  assert.deepEqual(cutLines(code), [...cutLines(separate[1].text), ...cutLines(separate[2].text)]);

  const [, engraving, carving, profile] = project.operations;
  project.operations = [engraving, profile, carving];
  const separated = planJob(project);
  assert.equal(canCombineToolpaths(separated), false);
  assert.deepEqual(outputFiles(separated, { combineAdjacent: true }), outputFiles(separated));
  profile.enabled = false;
  assert.equal(outputFiles(planJob(project), { combineAdjacent: true }).length, 1);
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

test('profile ramp follows corners, completes the cut at depth, and limits vertical feed', () => {
  const project = fixture('profile', rectangle(30, 30, 5, 20));
  Object.assign(project.operations[0], { side: 'on', depth: 3, rampLength: 8 });
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const cuts = plan.operations[0].moves.filter(move => move.type === 'cut');
  assert.deepEqual(cuts.slice(0, 6).map(({ x, y, z }) => [x, y, z + 0]), [
    [30, 30, 0], [35, 30, -1.25], [35, 33, -2], [35, 30, -2], [30, 30, -2], [35, 30, -2],
  ]);
  const nextPass = cuts.findIndex(move => move.z < -2);
  assert.deepEqual(cuts.slice(nextPass - 1, nextPass + 2).map(({ x, y, z }) => [x, y, z]), [
    [30, 30, -2], [35, 30, -2.625], [35, 33, -3],
  ]);
  approx(cuts[1].feed * 1.25 / Math.hypot(5, 1.25), project.tools[0].plunge, 1e-9);
  assert.match(outputFiles(plan)[0].text, /G1 X35\.0000 Y30\.0000 Z-1\.2500 F618\.4658/);
  assert.equal(JSON.parse(encodeProject(project)).operations[0].rampLength, 8);
  project.version = 3;
  delete project.operations[0].rampLength;
  assert.equal(planJob(project).operations[0].moves.find(move => move.type === 'cut').z, -2);
});

test('profile ramps preserve tabs and block entries that cannot fit', () => {
  const project = fixture('profile');
  Object.assign(project.operations[0], { side: 'on', depth: 15, tabs: true, tabWidth: 8, rampLength: 5 });
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const final = plan.operations[0].moves.filter(move => move.type === 'cut' && move.z === -15);
  assert.ok(final.some(move => move.x === 35 && move.y === 30));
  assert.ok(final.every(move => move.y !== 30 || move.x <= 38.5 || move.x >= 46.5));
  assert.ok(plan.operations[0].moves.some(move => move.x === 46.5 && move.y === 30 && move.z === -13));
  project.operations[0].rampLength = 10;
  assert.match(planJob(project).blockers[0], /ends before the first tab/);
  project.operations[0].tabs = false;
  project.shapes[0].closed = false;
  project.operations[0].rampLength = 81;
  assert.match(planJob(project).blockers[0], /fits along the cut path/);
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
  Object.assign(p.operations[0], { depth: 4, vcarveMode: 'medial' });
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

test('EdingCNC posts absolute .cnc programs with configurable dwell units', () => {
  const project = fixture('engrave');
  Object.assign(project.machine, { post: 'eding', spindle: 'controlled', spinUp: 1.25 });
  const [seconds] = outputFiles(planJob(project));
  assert.match(seconds.name, /\.cnc$/);
  assert.match(seconds.text, /G21\nG17 G40 G49 G50 G54 G69 G80 G90 G94\nG61\nG92\.1\nM5\nG0 Z6\.0000\nM3 S16000\nG4 P1\.250\nG0 X/);
  assert.match(seconds.text, /G0 Z6\.0000\nM5\nM30\n$/);
  project.machine.edingDwell = 'ms';
  const saved = JSON.parse(encodeProject(project));
  assert.equal(saved.machine.edingDwell, 'ms');
  const [milliseconds] = outputFiles(planJob(saved));
  assert.match(milliseconds.text, /\(EdingCNC G04 dwell parameter uses milliseconds\)/);
  assert.match(milliseconds.text, /G4 P1250\n/);
});

test('Centroid CNC12 Mill clears its local shift and uses second-based dwell before movement', () => {
  const project = fixture('engrave');
  Object.assign(project.machine, { post: 'centroid', units: 'in', spindle: 'controlled', spinUp: 1.25 });
  const [file] = outputFiles(planJob(project));
  assert.match(file.name, /\.cnc$/);
  assert.match(file.text, /G20\nG17 G40 G49 G50 G54 G69 G80 G90 G94\nG64 OFF\nG52 X0 Y0 Z0\nM5\nG0 Z0\.23622\nM3 S16000\nG4 P1\.25\nG0 X/);
  assert.doesNotMatch(file.text, /\bG92(?:\.1)?\b|\bM6\b/);
  assert.match(file.text, /G0 Z0\.23622\nM5\nM30\n$/);
  project.machine.spinUp = 0.001;
  assert.match(outputFiles(planJob(project))[0].text, /G4 P0\.01\n/);
  project.machine.spinUp = 0;
  assert.doesNotMatch(outputFiles(planJob(project))[0].text, /^G4\s/m);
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

test('automatic V-carving preserves a hole and caps the tapered cut at the selected depth', () => {
  const project = fixture('vcarve', rectangle(32, 34, 32, 24));
  const hole = shape('Inner letter counter', rectangle(44, 42, 8, 7), true);
  project.shapes.push(hole);
  project.operations[0].shapeIds.push(hole.id);
  Object.assign(project.operations[0], { depth: 2, startDepth: 1 });
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const [path] = plan.operations;
  assert.equal(path.vcarveStrategy, 'raster');
  assert.match(plan.notes.at(-1), /Raster V-carving/);
  assert.ok(path.moves.some(move => move.z < -2.9));
  // Independently sample the cutter width along every feed segment. Its cone
  // must fit in the outer rectangle while staying clear of the hole.
  for (let i = 1; i < path.moves.length; i++) {
    const a = path.moves[i - 1], b = path.moves[i];
    if (b.type !== 'cut') continue;
    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
      const x = a.x + (b.x - a.x) * fraction, y = a.y + (b.y - a.y) * fraction;
      const z = a.z + (b.z - a.z) * fraction;
      const relativeDepth = Math.max(0, -z - 1);
      const radius = relativeDepth * Math.tan(Math.PI / 6);
      assert.ok(relativeDepth <= 2);
      assert.ok(x - radius >= 31.9999 && x + radius <= 64.0001 && y - radius >= 33.9999 && y + radius <= 58.0001);
      const holeDistance = Math.hypot(Math.max(44 - x, x - 52, 0), Math.max(42 - y, y - 49, 0));
      assert.ok(radius <= holeDistance + 0.0001);
      if (!holeDistance) assert.ok(z > -1);
    }
  }
});

test('raster V-carving respects a concave notch and legacy medial mode rejects it', () => {
  const outline = [pt(30, 30), pt(55, 30), pt(55, 42), pt(42, 42), pt(42, 55), pt(30, 55)];
  const project = fixture('vcarve', outline);
  project.operations[0].vcarveMode = 'raster';
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const [result] = plan.operations;
  assert.equal(result.vcarveStrategy, 'raster');
  for (const point of result.moves.filter(move => move.type === 'cut')) {
    const radius = -point.z * Math.tan(Math.PI / 6);
    const notchDistance = Math.hypot(Math.max(42 - point.x, 0), Math.max(42 - point.y, 0));
    assert.ok(notchDistance > 0 && radius <= notchDistance + 0.0001);
  }
  project.operations[0].vcarveMode = 'medial';
  assert.match(planJob(project).blockers[0], /strictly convex/);
});

test('raster V-carving scales to a detailed sign and preserves every counter', () => {
  const project = newProject();
  const circle = (x, y, radius, count) => Array.from({ length: count }, (_, i) => {
    const angle = i * 2 * Math.PI / count;
    return pt(x + radius * Math.cos(angle), y + radius * Math.sin(angle));
  });
  const centers = Array.from({ length: 7 }, (_, i) => pt(33 + 37 * i, i % 2 ? 72 : 52));
  project.shapes = centers.flatMap(({ x, y }, i) => [
    shape(`Detail ${i + 1}`, circle(x, y, 13, 380), true),
    shape(`Counter ${i + 1}`, circle(x, y, 8, 160), true),
  ]);
  project.operations = [makeOperation('vcarve', project.shapes.map(vector => vector.id), project)];
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const [operation] = plan.operations;
  assert.equal(operation.vcarveStrategy, 'raster');
  assert.ok(operation.moves.length > 2000);
  assert.match(outputFiles(plan)[0].text, /G1/);
  const visited = new Set();
  for (let i = 1; i < operation.moves.length; i++) {
    const a = operation.moves[i - 1], b = operation.moves[i];
    if (b.type !== 'cut') continue;
    const center = centers.findIndex(p => Math.hypot(p.x - b.x, p.y - b.y) <= 13);
    assert.notEqual(center, -1);
    visited.add(center);
    const p = centers[center];
    for (const fraction of [0, 0.5, 1]) {
      const x = a.x + (b.x - a.x) * fraction, y = a.y + (b.y - a.y) * fraction;
      const z = a.z + (b.z - a.z) * fraction;
      const distance = Math.hypot(p.x - x, p.y - y);
      const radius = Math.max(0, -z) * Math.tan(Math.PI / 6);
      assert.ok(distance - radius >= 7.998);
      assert.ok(distance + radius <= 13.0001);
    }
  }
  assert.equal(visited.size, centers.length);
});
