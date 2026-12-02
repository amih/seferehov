import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iou, length } from '../src/poly.js';

const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test('iou: the same outline, half of it, none of it, either way round', () => {
  assert.equal(iou(sq(0, 0, 1, 1), sq(0, 0, 1, 1)), 1);
  assert.equal(iou(sq(0, 0, 1, 1), sq(0, 0, 0.5, 1)), 0.5);
  assert.equal(iou(sq(0, 0, 1, 1), sq(2, 2, 3, 3)), 0);
  assert.equal(iou([...sq(0, 0, 1, 1)].reverse(), sq(0, 0, 0.5, 1)), 0.5);
});

test('length: the long side, in the photo\'s proportions', () => {
  assert.equal(length(sq(0, 0, 0.1, 0.5), 1), 0.5);
  assert.equal(length(sq(0, 0, 0.1, 0.5), 10), 1);
});
