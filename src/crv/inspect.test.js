import assert from 'node:assert/strict';
import test from 'node:test';
import { arrayBuffer, fixtureCrv } from './fixture.js';
import { readCompound } from './compound.js';
import { planJob } from '../cam.js';
import { outputFiles } from '../post.js';
import { encodeProject, validateProject } from '../project.js';
import { fixtureFont } from '../text/fixture.js';
import { outlineText, readOutlineFont } from '../text/outlines.js';
import { crvJob } from './import-job.js';
import { inspectCrv } from './inspect.js';
import { bounds } from '../geometry.js';

test('CRV inspector reads native version, stock, preview and stream presence', () => {
  const facts = inspectCrv(arrayBuffer(fixtureCrv()));
  assert.equal(facts.product, 'VCarve Pro');
  assert.equal(facts.version, '12.000');
  assert.deepEqual(facts.material, { width: 230, height: 160, thickness: 12.75, sourceUnits: 'mm' });
  assert.equal(facts.hasVectors, true);
  assert.equal(facts.hasStoredToolpaths, true);
  assert.equal(facts.editable, null);
  assert.equal(new TextDecoder().decode(facts.preview.subarray(0, 6)), 'GIF89a');
});

test('native CRV recovers connected editable lines and arcs at stock scale', () => {
  const facts = inspectCrv(arrayBuffer(fixtureCrv({ contours: {} })));
  const { shapes, skipped } = facts.editable;
  assert.equal(skipped, 1);
  assert.equal(shapes.length, 2);
  assert.equal(shapes[0].name, 'Parts · 1');
  assert.equal(shapes[0].closed, true);
  assert.ok(shapes[0].points.length > 4);
  assert.ok(Math.abs(bounds(shapes[0].points).bottom - (20 - 10 * Math.SQRT2)) < 0.03);
  assert.deepEqual(shapes[1].points, [{ x: 45, y: 20 }, { x: 55, y: 20 }]);
  assert.equal(shapes[1].closed, false);
  const inches = inspectCrv(arrayBuffer(fixtureCrv({ inches: true, contours: { outsideStock: true } })));
  assert.equal(inches.editable.shapes.length, 1);
  assert.ok(Math.abs(bounds(inches.editable.shapes[0].points).right - 30) < 1e-10);
  assert.equal(inches.editable.skipped, 2);
});

test('native CRV leaves ambiguous sheets, malformed groups and wrong owners outside the drawing', () => {
  for (const option of ['unknownFirst', 'wrongOwner']) {
    const facts = inspectCrv(arrayBuffer(fixtureCrv({ contours: { [option]: true } })));
    assert.deepEqual(facts.editable, { shapes: [], skipped: 3 });
    assert.ok(facts.material && facts.preview);
  }
  const multiple = inspectCrv(arrayBuffer(fixtureCrv({ contours: { multiSheet: true } })));
  assert.equal(multiple.editable, null);
  assert.ok(multiple.material && multiple.preview);
  const gap = inspectCrv(arrayBuffer(fixtureCrv({ contours: { gap: true } })));
  assert.deepEqual(gap.editable.shapes.map(shape => shape.name), ['Parts · 2']);
  assert.equal(gap.editable.skipped, 2);
});

test('native CRV recovers nested cubic outlines, follows inline tabs, and reads mirrored circles in sheet space', () => {
  const { shapes, skipped } = inspectCrv(arrayBuffer(fixtureCrv({ contours: { grouped: true } }))).editable;
  assert.equal(skipped, 0);
  assert.deepEqual(shapes.map(shape => shape.name), ['Parts · 1', 'Parts · 2.1.1', 'Parts · 2.1.2', 'Parts · 3']);
  assert.ok(shapes.every(shape => shape.closed));
  assert.ok(shapes[1].sourceGroup);
  assert.equal(shapes[1].sourceGroup, shapes[2].sourceGroup);
  assert.equal(shapes[0].sourceGroup, undefined);
  assert.equal(shapes[3].sourceGroup, undefined);
  assert.ok(Math.abs(bounds(shapes[1].points).top - 65) < 0.03);
  const circle = bounds(shapes[3].points);
  assert.ok(Math.abs(circle.left - 46) < 0.03 && Math.abs(circle.right - 54) < 0.03);
});

test('native CRV skips a foreign group and keeps on parsing after an invalid cubic with a known boundary', () => {
  const foreign = inspectCrv(arrayBuffer(fixtureCrv({ contours: { grouped: true, badSheet: true } }))).editable;
  assert.deepEqual(foreign.shapes.map(shape => shape.name), ['Parts · 1']);
  assert.equal(foreign.skipped, 2);
  const badCurve = inspectCrv(arrayBuffer(fixtureCrv({ contours: { grouped: true, badControl: true } }))).editable;
  assert.deepEqual(badCurve.shapes.map(shape => shape.name), ['Parts · 1', 'Parts · 2.1.2', 'Parts · 3']);
  assert.equal(badCurve.skipped, 1);
});

test('native CRV reads live text and resumes authored geometry only after a verified text footer', () => {
  const read = brokenText => inspectCrv(arrayBuffer(fixtureCrv({ contours: { liveText: true, brokenText } }))).editable;
  const text = { layer: 'Parts', text: 'HELLO SHOP', font: 'Fixture Serif', originalId: '1d'.repeat(16) };
  const complete = read(false);
  assert.deepEqual(complete.liveText, [{ ...text, placement: { x: 40, y: 40, height: 8, angle: 0 } }]);
  assert.deepEqual(complete.shapes.map(shape => shape.name), ['Parts · 1', 'Parts · 3']);
  assert.equal(complete.skipped, 2);
  const broken = read(true);
  assert.deepEqual(broken.liveText, [text]);
  assert.deepEqual(broken.shapes.map(shape => shape.name), ['Parts · 1']);
  assert.equal(broken.skipped, 3);
});

test('saved profiles are drafted only with verified source vectors and supported machining settings', () => {
  const read = savedToolpaths => inspectCrv(arrayBuffer(fixtureCrv({ contours: {}, savedToolpaths })));
  const complete = read({});
  const [profile] = complete.profileDrafts;
  assert.equal(profile.name, 'Fixture cutout');
  assert.equal(profile.kind, 'Profile Outside');
  assert.equal(profile.cutDepth, 3);
  assert.deepEqual(profile.profile, { selection: [complete.editable.shapes[0].originalId], side: 'outside', tabs: true, tabWidth: 4, tabHeight: 1 });
  for (const options of [{ missingVector: true }, { advanced: true }]) {
    const partial = read(options);
    assert.deepEqual(partial.profileDrafts, []);
    assert.equal(partial.savedToolpaths[0].cutDepth, 3);
  }
  const inches = inspectCrv(arrayBuffer(fixtureCrv({ inches: true, contours: {}, savedToolpaths: {} })));
  assert.ok(Math.abs(inches.profileDrafts[0].cutDepth - 3) < 1e-10);
});

test('native inch stock converts to millimeters and unsupported material stays unverified', () => {
  const native = inspectCrv(arrayBuffer(fixtureCrv({ inches: true, withPreview: false })));
  assert.equal(native.preview, null);
  assert.equal(native.material.sourceUnits, 'in');
  assert.equal(native.material.width, 254);
  assert.ok(Math.abs(native.material.thickness - 19.05) < 1e-9);
  const newer = inspectCrv(arrayBuffer(fixtureCrv({ version: '12.500' })));
  assert.equal(newer.material, null);
  assert.ok(newer.preview);
});

test('compound reader supports regular and mini streams and rejects a circular sector chain', () => {
  const original = fixtureCrv();
  const reader = readCompound(arrayBuffer(original));
  assert.equal(reader.read('VectorData/2dDataV2', 5000).length, 4097);
  assert.throws(() => reader.read('VectorData/2dDataV2', 4096), /exceeds the supported size/);
  const bad = Buffer.from(original);
  const sectorSize = 2 ** bad.readUInt16LE(30), directoryStart = bad.readUInt32LE(48);
  const firstFat = bad.readUInt32LE(76);
  bad.writeUInt32LE(directoryStart, (firstFat + 1) * sectorSize + 4 * directoryStart);
  assert.throws(() => inspectCrv(arrayBuffer(bad)), /circular/);
  assert.throws(() => inspectCrv(arrayBuffer(original.subarray(0, -1))), /Truncated/);
});

test('a renamed compound document cannot masquerade as a Vectric project', () => {
  assert.throws(() => inspectCrv(arrayBuffer(fixtureCrv({ product: 'Other Software' }))), /not a supported VCarve or Cut2D/);
});


test('saved pocket drafts flatten complete source groups and regenerate a program at the source depths', () => {
  const read = (contours, savedToolpaths = {}) => inspectCrv(arrayBuffer(fixtureCrv({
    inches: true, contours: { grouped: true, ...contours }, savedToolpaths: { kind: 'pocket', ...savedToolpaths },
  })));
  const info = read({});
  const [source] = info.toolpathDrafts;
  assert.equal(source.operation, 'pocket');
  assert.deepEqual(source.pocket.selection, ['16'.repeat(16), '17'.repeat(16)]);
  assert.ok(Math.abs(source.startDepth - 1) < 1e-10 && Math.abs(source.cutDepth - 3) < 1e-10);
  assert.deepEqual(read({ badControl: true }).toolpathDrafts, []);
  assert.deepEqual(read({}, { advanced: true }).toolpathDrafts, []);
  assert.deepEqual(read({}, { missingVector: true }).toolpathDrafts, []);
  assert.deepEqual(crvJob(info, 'Pocket.crv', { drawing: true }).operations, []);
  const job = crvJob(info, 'Pocket.crv', { drawing: true, drafts: true });
  assert.equal(job.operations[0].enabled, false);
  assert.deepEqual(job.operations[0].shapeIds, job.shapes.slice(1, 3).map(vector => vector.id));
  job.operations[0].enabled = true;
  const plan = planJob(job);
  assert.deepEqual(plan.blockers, []);
  assert.match(outputFiles(plan)[0].text, /Z-4\.0000/);
});

test('saved V-carve drafts retain checked text references and wait for regenerated outlines', () => {
  const read = (contours, savedToolpaths = {}) => inspectCrv(arrayBuffer(fixtureCrv({
    contours: { liveText: true, ...contours }, savedToolpaths: { kind: 'vcarve', ...savedToolpaths },
  })));
  const info = read({});
  assert.deepEqual(info.toolpathDrafts[0].vcarve.selection, ['15'.repeat(16), '1d'.repeat(16)]);
  assert.equal(info.toolpathDrafts[0].cutDepth, undefined);
  assert.equal(read({}, { flat: true }).toolpathDrafts[0].cutDepth, 2);
  assert.deepEqual(read({ brokenText: true }).toolpathDrafts, []);
  assert.deepEqual(read({}, { advanced: true }).toolpathDrafts, []);
  const job = validateProject(JSON.parse(encodeProject(crvJob(info, 'Carve.crv', { drawing: true, drafts: true }))));
  const [op] = job.operations;
  assert.equal(op.enabled, false);
  assert.equal(op.crvDraft, 'vcarve-limit');
  assert.deepEqual(op.textIds, [job.texts[0].id]);
  op.enabled = true;
  assert.match(planJob(job).blockers.join(), /Generate outlines for all linked text blocks/);
  assert.throws(() => outputFiles(planJob(job)), /Resolve all toolpath checks/);
  const text = { ...job.texts[0], text: 'O' };
  job.texts[0] = text;
  job.shapes.push(...outlineText(text, readOutlineFont(fixtureFont())));
  const plan = planJob(job);
  assert.deepEqual(plan.blockers, []);
  const [program] = outputFiles(plan);
  assert.match(program.text, /G1/);
  assert.ok(plan.operations[0].moves.some(move => move.type === 'cut' && move.x >= text.x && move.z < 0));
});

test('saved tools carry verified feed rates and share one library entry across matching operations', () => {
  const info = inspectCrv(arrayBuffer(fixtureCrv({ contours: {}, savedToolpaths: { tool: {}, repeat: true } })));
  const [first, second] = info.savedToolpaths;
  const expected = { name: 'Fixture end mill', kind: 'flat', diameter: 3.175, angle: 60,
    stepdown: 1.27, stepover: 1.016, rpm: 12000, feed: 381, plunge: 101.6 };
  assert.deepEqual(first.tool, expected);
  assert.deepEqual(second.tool, expected);
  const job = crvJob(info, 'Cutter.crv', { drawing: true, drafts: true });
  const operation = job.operations[0];
  assert.equal(operation.toolId, job.operations[1].toolId);
  assert.deepEqual(job.tools.filter(tool => tool.name === expected.name), [{ ...expected, id: operation.toolId }]);
  assert.ok(job.operations.every(op => !op.enabled));
  operation.enabled = true;
  job.machine.spindle = 'controlled';
  const [program] = outputFiles(planJob(job));
  assert.match(program.text, /M3 S12000/);
  assert.match(program.text, /F101\.6/);
  assert.match(program.text, /F381\.0000(?:\s|$)/);
});

test('a V-bit uses the archived angle, and unverified rate units leave both rates unset', () => {
  const raw = fixtureCrv({ contours: { liveText: true }, savedToolpaths: { kind: 'vcarve', tool: { rateUnits: 0 } } });
  const info = inspectCrv(arrayBuffer(raw));
  const [source] = info.savedToolpaths;
  assert.equal(source.tool.angle, 75);
  assert.deepEqual([source.tool.feed, source.tool.plunge], [null, null]);

  const pocket = inspectCrv(arrayBuffer(fixtureCrv({
    contours: { grouped: true }, savedToolpaths: { kind: 'pocket', tool: { rateUnits: 0 } },
  })));
  const imported = crvJob(pocket, 'Pocket.crv', { drawing: true, drafts: true });
  const reloaded = validateProject(JSON.parse(encodeProject(imported)));
  const [op] = reloaded.operations;
  op.enabled = true;
  assert.match(planJob(reloaded).blockers.join(), /Set cut and plunge feeds for the selected cutter/);
  assert.throws(() => outputFiles(planJob(reloaded)), /Resolve all toolpath checks/);
  const bit = reloaded.tools.find(tool => tool.id === op.toolId);
  bit.feed = 500;
  bit.plunge = 100;
  assert.equal(planJob(reloaded).blockers.length, 0);

  const corrupted = inspectCrv(arrayBuffer(fixtureCrv({ contours: {}, savedToolpaths: { tool: { corrupted: true } } })));
  assert.equal(corrupted.savedToolpaths[0].tool, undefined);
  assert.equal(corrupted.toolpathDrafts.length, 1);
});

test('native inspection preserves nested operation folders and separate 3D preview and cutter recovery', () => {
  const read = (extra = {}, withPreview3d = true) => inspectCrv(arrayBuffer(fixtureCrv({
    savedToolpaths: { kind: 'finish3d', tool: {}, folders: true, ...extra }, withPreview3d,
  })));
  const info = read();
  const [first, second] = info.savedToolpaths;
  assert.deepEqual([first.folder, second.folder], [['Carving'], ['Carving', 'Options']]);
  assert.deepEqual([first.name, second.name], ['Fixture finishing', 'Fixture finishing 2']);
  assert.deepEqual([first.kind, second.kind], ['3D finishing', '3D finishing']);
  assert.equal(first.tool.kind, 'ball');
  assert.deepEqual(info.toolpathDrafts, []);
  assert.ok(info.preview3d?.length > 45);
  const job = crvJob(info, 'Relief.crv', { cutters: true });
  assert.equal(job.shapes.length, 0);
  assert.equal(job.operations.length, 0);
  assert.deepEqual(job.tools.filter(tool => tool.name === 'Fixture ball nose').map(tool => tool.diameter), [3.175]);

  const incomplete = read({ incomplete: true });
  assert.equal(incomplete.savedToolpaths, null);
  assert.ok(incomplete.preview3d);
  assert.equal(read({}, 'oversized').preview3d, null);
});
