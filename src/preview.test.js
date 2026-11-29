import test from 'node:test';
import assert from 'node:assert/strict';
import { cutterSweep } from './preview.js';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);

test('stock preview computes each cutter profile across continuous varying-Z motion', () => {
  const a = { x: 0, y: 0, z: 0 }, b = { x: 10, y: 0, z: -5 };
  const flat = cutterSweep({ kind: 'flat', diameter: 4 }).between(a, b);
  const ball = cutterSweep({ kind: 'ball', diameter: 4 }).between(a, b);
  const vbit = cutterSweep({ kind: 'vbit', diameter: 4, angle: 90 }).between(a, b);
  close(flat(5, 1), 2.5 + Math.sqrt(3) / 2);
  close(ball(5, 1), 2.5 - 2 + Math.sqrt(3 * 1.25));
  close(vbit(5, 1), 2.5 - Math.sqrt(0.75));
  close(ball(5, 2.1), 0);
  close(cutterSweep({ kind: 'ball', diameter: 4 }).between(a, { ...a, z: -3 })(1, 0), 1 + Math.sqrt(3));
});
