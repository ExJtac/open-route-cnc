import test from 'node:test';
import assert from 'node:assert/strict';
import { makeOperation, newProject, rotaryDemoProject, rotaryReliefDemoProject, shape, validateProject } from '../project.js';
import { planJob } from '../cam.js';
import { outputFiles } from '../post.js';
import { pt, rectangle } from '../geometry.js';
import { prepareSurface } from '../relief/surface.js';
import { prepareRotaryRelief } from './relief.js';
import { rotaryTravel, workStock } from './setup.js';

function testJob(post = 'linuxcnc') {
  const project = newProject();
  project.machine.post = post;
  project.rotary = { diameter: 100 / Math.PI, direction: 'positive', maxAngle: 90, maxAngularFeed: 180 };
  const path = shape('Arc trace', [pt(25.4, 0), pt(25.4, 25)], false);
  project.shapes = [path];
  project.operations = [makeOperation('engrave', [path.id], project)];
  return project;
}

test('LinuxCNC wraps 25 mm into exactly 90 degrees with axis-rate-limited inverse time', () => {
  const project = testJob();
  assert.equal(workStock(project).height, 100);
  assert.equal(project.stock.height, 200);
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const file = outputFiles(plan)[0];
  assert.match(file.text, /G0 Z6\.0000\n[^\n]+\nG0 Y0\.0000/);
  assert.match(file.text, /G0 X25\.4000 A0\.00000\nG1 Z-0\.5000 F150\.0000\nG93\nG1 X25\.4000 A90\.00000 Z-0\.5000 F2\.000000/);
  assert.match(file.text, /G0 Z6\.0000\nG94\nM5\nM2\n$/);
});

test('Mach3 in inch mode reverses A without scaling degrees or inverse time', () => {
  const project = testJob('mach3');
  project.machine.units = 'in';
  project.rotary.direction = 'negative';
  project.stock.origin = 'center';
  project.stock.width = 50.8;
  const [file] = outputFiles(planJob(project));
  assert.match(file.name, /\.tap$/);
  assert.match(file.text, /G20\n/);
  assert.match(file.text, /G1 X0\.00000 A-90\.00000 Z-0\.01969 F2\.000000/);
  assert.match(file.text, /G94\nM5\nM30\n$/);
});

test('pure axial and vertical feed use G94 after a rotary sweep', () => {
  const project = testJob();
  project.shapes[0].points.push(pt(52, 25));
  const file = outputFiles(planJob(project))[0];
  assert.match(file.text, /A90\.00000 Z-0\.5000 F2\.000000\nG94\nG1 X52\.0000 Z-0\.5000 F650\.0000/);
});

test('a combined rotary program returns to G94 and retracts before the next toolpath', () => {
  const project = testJob();
  project.operations.push({ ...makeOperation('engrave', [project.shapes[0].id], project), name: 'Second pass' });
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const [file] = outputFiles(plan, { combineAdjacent: true });
  assert.match(file.text, /A90\.00000 Z-0\.5000 F2\.000000\nG0 Z6\.0000\nG94\nG0 Z6\.0000\n\(02 Second pass\)\nG0 X25\.4000 A0\.00000\nG1 Z-0\.5000 F150\.0000\nG93/);
  assert.equal(file.text.match(/^G0 Y0\.0000$/gm).length, 1);
  assert.equal(file.text.match(/^M2$/gm).length, 1);
});

test('rotary jobs fail closed on incompatible setup, travel, and non-engraving operations', () => {
  const project = testJob('grbl');
  assert.match(planJob(project).blockers[0], /LinuxCNC or Mach3/);
  project.machine.post = 'linuxcnc';
  project.rotary.maxAngle = 80;
  assert.match(planJob(project).blockers[0], /A-axis travel/);
  project.rotary.maxAngle = 90;
  project.operations[0].kind = 'profile';
  assert.match(planJob(project).blockers[0], /centerline engraving/);
  project.operations[0].kind = 'engrave';
  project.stock.thickness = 30;
  project.operations[0].depth = 18;
  assert.match(planJob(project).blockers[0], /center of the blank/);
});

test('the rotary sample and a pre-rotary project both load with the intended stock semantics', () => {
  const sample = validateProject(JSON.parse(JSON.stringify(rotaryDemoProject())));
  assert.equal(sample.version, 5);
  assert.ok(sample.rotary);
  assert.equal(planJob(sample).blockers.length, 0);
  const older = newProject();
  older.version = 2;
  delete older.rotary;
  assert.equal(validateProject(older).rotary, null);
});

test('rotary compensation protects a ridge missed by a planar sweep', () => {
  const rotary = { diameter: 40 };
  const model = { x: 10, y: 10, width: 20, aspect: 1, topDepth: 0, depth: 10,
    facets: [[0.4, 0.66, 0.2, 0.6, 0.66, 0.2, 0.5, 0.68, 0.2]] };
  const center = pt(20, 20), cutter = 2;
  const phase = (23.2 - center.y) / 20;
  const lateral = 12 * Math.sin(phase), height = 12 * Math.cos(phase) - 20;
  const rotarySurface = prepareRotaryRelief(model, rotary, cutter), planar = prepareSurface(model);
  assert.ok(lateral < cutter);
  for (const ball of [false, true]) {
    const tip = height - (ball ? cutter - Math.sqrt(cutter ** 2 - lateral ** 2) : 0);
    assert.ok(planar.sweptHeight(center, center, cutter, ball, () => {}) < tip);
    assert.ok(rotarySurface.sweptHeight(center, center, cutter, ball, () => {}) >= tip);
  }
});

test('wrapped roughing and finishing preserve clearance and post variable radial depth', () => {
  const project = rotaryReliefDemoProject();
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.operations.map(operation => operation.tool.kind), ['flat', 'ball']);
  const [rough, finish] = plan.operations;
  const deepest = item => Math.min(...item.moves.map(move => move.z));
  assert.ok(deepest(finish) < deepest(rough));
  for (const operation of plan.operations) {
    assert.ok(operation.moves.every(move => move.y > 0 && move.y < rotaryTravel(project.rotary)));
    assert.ok(operation.moves.every(move => move.type !== 'rapid' || move.z === project.stock.clearance));
    assert.equal(operation.moves.at(-1).z, project.stock.clearance);
  }
  const [roughFile, finishFile] = outputFiles(plan);
  assert.match(roughFile.name, /3d-roughing\.ngc$/);
  assert.match(roughFile.text, /G0 X[\d.]+ A[\d.]+/);
  const wrappedCuts = finishFile.text.match(/^G1 X\S+ A\S+ Z-\S+ F\S+$/gm);
  assert.ok(wrappedCuts.length > 200);
  assert.ok(new Set(wrappedCuts.map(line => line.match(/Z(-\S+)/)[1])).size > 20);
  assert.match(finishFile.text, /G93\nG1 X[^\n]+ A[^\n]+ Z-/);
  assert.match(finishFile.text, /G0 Z6\.0000\nG94\nM5\nM2\n$/);
  project.machine.post = 'mach3';
  project.rotary.direction = 'negative';
  const mach = outputFiles(planJob(project))[1];
  assert.match(mach.name, /\.tap$/);
  assert.match(mach.text, /G1 X\S+ A-\S+ Z-\S+ F/);
});

test('rotary relief rejects seam, travel and core violations and protects vector boundaries', () => {
  const project = rotaryReliefDemoProject();
  project.relief.y = 2.5;
  assert.match(planJob(project).blockers[0], /clearance from the seam/);
  project.relief.y = 60;
  assert.match(planJob(project).blockers[0], /exceeds configured A-axis travel/);
  project.relief.y = 25;
  project.stock.thickness = project.rotary.diameter / 2;
  project.relief.depth = project.rotary.diameter / 2;
  assert.match(planJob(project).blockers[0], /center of the blank/);
  project.relief.depth = 5;
  const outer = shape('Usable sector', rectangle(15, 26, 25, 32), true);
  project.shapes = [outer];
  project.operations = [makeOperation('rough3d', [outer.id], project)];
  const plan = planJob(project);
  assert.deepEqual(plan.blockers, []);
  const [{ region, tool }] = plan.operations;
  assert.ok(region.bottom - 26 > tool.diameter / 2);
  assert.ok(58 - region.top > tool.diameter / 2);
});
