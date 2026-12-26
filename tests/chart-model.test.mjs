import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, alignDrawings, average, bollinger, ema, macdSeries, measure, rangeStart, rsiSeries } from '../web/assets/js/chart-model.js';

const sessions = [
  { t: '2024-12-30', o: 9, h: 11, l: 8, c: 10, v: 100 },
  { t: '2024-12-31', o: 10, h: 11, l: 7, c: 8, v: 35 },
  { t: '2025-01-02', o: 8, h: 14, l: 8, c: 12, v: 200 },
  { t: '2025-01-06', o: 12, h: 13, l: 10, c: 11, v: null },
];
const dates = sessions.map((b) => b.t);

test('weekly OHLCV uses Monday boundaries across the year and skips exchange holidays', () => {
  const copy = structuredClone(sessions);
  assert.deepEqual(aggregate(sessions, 'W'), [
    { t: '2025-01-02', o: 9, h: 14, l: 7, c: 12, v: 335 },
    sessions[3],
  ]);
  assert.deepEqual(sessions, copy);
  assert.deepEqual(aggregate(sessions, 'D'), copy);
});

test('month ends use the last observed close and incomplete volume stays missing', () => {
  assert.deepEqual(aggregate(sessions, 'M'), [
    { t: '2024-12-31', o: 9, h: 11, l: 7, c: 8, v: 135 },
    { t: '2025-01-06', o: 8, h: 14, l: 8, c: 11, v: null },
  ]);
});

test('moving averages only use complete trailing windows', () => {
  assert.deepEqual(average(sessions, 2), [null, 9, 10, 11.5]);
  assert.deepEqual(average(sessions, 5), [null, null, null, null]);
});

test('calendar month range clamps to leap day and selects first available session', () => {
  const rows = ['2024-02-28','2024-02-29','2024-03-01','2024-03-29','2024-03-31'].map((t) => ({ t }));
  assert.equal(rangeStart(rows, 1), 1);
  assert.equal(rangeStart(rows.filter((_, i) => i !== 1), 1), 1);
  assert.equal(rangeStart(rows, 0), 0);
  assert.equal(rangeStart([], 12), 0);
});

test('measurement counts intervals and preserves the direction of the clicks', () => {
  assert.deepEqual(measure([dates[0], 8], [dates[2], 10], dates), { count: 2, change: 25 });
  assert.equal(measure([dates[3], 10], [dates[0], 5], dates).change, -50);
  assert.equal(measure([dates[1], 0], [dates[2], 5], dates).change, null);
});

test('drawings stay on the same period as the latest weekly or monthly close advances', () => {
  const trend = { type: 'trend', a: [dates[0], 10], b: [dates[3], 12] };
  const level = { type: 'level', a: [dates[0], 11] };
  const updated = ['2025-01-02','2025-01-08'];
  assert.deepEqual(alignDrawings([trend], updated, 'W'), [
    { type: 'trend', a: [updated[0], 10], b: [updated[1], 12] },
  ]);
  const month = alignDrawings([trend], ['2024-12-31','2025-01-31'], 'M')[0];
  assert.deepEqual(month.b, ['2025-01-31', 12]);
  assert.deepEqual(alignDrawings([trend, level], updated, 'D'), [level]);
  assert.equal(trend.b[0], dates[3]);
  const fib = { type: 'fib', a: [dates[0], 10], b: [dates[3], 12] };
  assert.deepEqual(alignDrawings([fib], updated, 'W'), [
    { type: 'fib', a: [updated[0], 10], b: [updated[1], 12] },
  ]);
});

test('EMA, Bollinger, RSI, and MACD compute cleanly over multi-bar series', () => {
  const series = Array.from({ length: 40 }, (_, i) => ({
    t: `2025-01-${String(i + 1).padStart(2, '0')}`,
    c: 100 + i * 1.5 + (i % 2 === 0 ? 1 : -1),
  }));
  const e5 = ema(series, 5);
  assert.equal(e5[3], null);
  assert.ok(Number.isFinite(e5[4]) && e5[39] > e5[4]);

  const bb = bollinger(series, 20, 2);
  assert.equal(bb.mid[18], null);
  assert.ok(bb.upper[39] > bb.mid[39] && bb.mid[39] > bb.lower[39]);

  const rsi = rsiSeries(series, 14);
  assert.equal(rsi[13], null);
  assert.ok(rsi[39] > 50 && rsi[39] <= 100);

  const macd = macdSeries(series, 12, 26, 9);
  assert.equal(macd.dif[24], null);
  assert.ok(Number.isFinite(macd.dif[39]) && Number.isFinite(macd.dea[39]) && Number.isFinite(macd.hist[39]));
});
