import assert from 'node:assert/strict';
import test from 'node:test';
import { arrayBuffer, fixtureCrv } from './fixture.js';
import { readCompound } from './compound.js';
import { inspectCrv } from './inspect.js';

test('CRV inspector reads native version, stock, preview and stream presence', () => {
  const facts = inspectCrv(arrayBuffer(fixtureCrv()));
  assert.equal(facts.product, 'VCarve Pro');
  assert.equal(facts.version, '12.000');
  assert.deepEqual(facts.material, { width: 230, height: 160, thickness: 12.75, sourceUnits: 'mm' });
  assert.equal(facts.hasVectors, true);
  assert.equal(facts.hasStoredToolpaths, true);
  assert.equal(new TextDecoder().decode(facts.preview.subarray(0, 6)), 'GIF89a');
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
