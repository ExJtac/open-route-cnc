import test from 'node:test';
import assert from 'node:assert/strict';
import { makeOperation, newProject, rotaryDemoProject, shape, validateProject } from '../project.js';
import { planJob } from '../cam.js';
import { outputFiles } from '../post.js';
import { pt } from '../geometry.js';
import { workStock } from './setup.js';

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
  assert.equal(sample.version, 4);
  assert.ok(sample.rotary);
  assert.equal(planJob(sample).blockers.length, 0);
  const older = newProject();
  older.version = 2;
  delete older.rotary;
  assert.equal(validateProject(older).rotary, null);
});
