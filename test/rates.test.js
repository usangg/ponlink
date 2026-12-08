import test from 'node:test';
import assert from 'node:assert/strict';
import { COUNTER_32_MAX, computeRate, counterDelta, utilization } from '../src/rates.js';

test('counterDelta: обычный прирост 64-битного счётчика', () => {
  assert.equal(counterDelta(1000, 2500, 64), 1500);
});

test('counterDelta: переход через 2^32 для 32-битного счётчика', () => {
  const prev = COUNTER_32_MAX - 100;
  assert.equal(counterDelta(prev, 50, 32), 150);
});

test('counterDelta: сброс счётчика даёт null, а не гигантский скачок', () => {
  assert.equal(counterDelta(5_000_000, 10, 64), null);
  assert.equal(counterDelta(5_000_000, 10, 32), null);
});

test('counterDelta: нечисловые значения и отрицательные счётчики', () => {
  assert.equal(counterDelta(null, 10, 64), null);
  assert.equal(counterDelta(undefined, 10, 32), null);
  assert.equal(counterDelta(-1, 10, 64), null);
});

test('computeRate: октеты → биты в секунду', () => {
  // 125 000 октетов за 1 с = 1 000 000 бит/с
  assert.equal(computeRate(0, 125_000, 1000, 64), 1_000_000);
  // тот же прирост за 2 с = 500 000 бит/с
  assert.equal(computeRate(0, 125_000, 2000, 64), 500_000);
});

test('computeRate: неизвестный интервал или сброс счётчика', () => {
  assert.equal(computeRate(0, 100, 0, 64), null);
  assert.equal(computeRate(0, 100, -5, 64), null);
  assert.equal(computeRate(100, 0, 1000, 64), null);
});

test('utilization: процент от скорости, с потолком 100', () => {
  assert.equal(utilization(500_000_000, 1_000_000_000), 50);
  assert.equal(utilization(2_000_000_000, 1_000_000_000), 100);
  assert.equal(utilization(null, 1_000_000_000), null);
  assert.equal(utilization(1000, 0), null);
});
