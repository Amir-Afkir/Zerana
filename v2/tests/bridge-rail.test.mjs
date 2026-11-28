import assert from 'node:assert/strict';
import test from 'node:test';
import { appendRailDetails } from '../dist/generation/bridges/rail-mesh.js';

test('rail detail spans the bridge at a fixed gauge and bounds sleeper cost', () => {
  const details = [];
  const span = 402, width = 3.05;
  appendRailDetails(span, width, (...detail) => details.push(detail));

  const ties = details.filter(detail => detail.at(-1) === 'sleeper');
  const rails = details.filter(detail => detail.at(-1) === 'steel');
  assert.ok(ties.length > 50 && ties.length <= 96);
  assert.ok(details.every(([a, b, lo, hi]) => a >= 0 && a < b && b <= span && lo >= -width / 2 && hi <= width / 2));
  assert.equal(rails.length, 2);
  assert.ok(rails.every(([a, b, , , bottom, top]) => a === 0 && b === span && top > bottom && bottom === ties[0][5]));
  assert.ok(Math.abs(rails[1][2] - rails[0][3] - 1.435) < 1e-9);
});
