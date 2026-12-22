import test from 'node:test';
import assert from 'node:assert/strict';
import { barPoint, styleChart, tickLabel } from '../web/assets/js/chart-style.js';
import {
  fmtCompact, fmtMoneyCompact, fmtNum, fmtPct, fmtPrice, fmtSigned, fmtSignedMoney,
} from '../web/assets/js/utils.js';

const theme = {
  font: 'Inter, sans-serif', ink: '#121212', dim: '#444', mute: '#666', grid: '#eee',
  border: '#ddd', pointer: '#888', panel: '#fff', shadow: 'none', band: '#eee',
};

test('quotes, ratios and abbreviated money share separators and keep unit-specific precision', () => {
  assert.equal(fmtNum(1234567.89), '1,234,567.89');
  assert.equal(fmtPrice(0.05), '0.0500');
  assert.equal(fmtCompact(123456789000), '1,234.57 亿');
  assert.equal(fmtMoneyCompact(-125000000), '-1.3 亿美元');
  assert.equal(fmtSignedMoney(1900.35), '+$1,900.35');
  assert.equal(fmtSigned(-2, 0, ' bp'), '-2 bp');
  assert.equal(fmtPct(0.456, 1, false), '0.5%');
  assert.equal(fmtPct('1234.56'), '+1,234.56%');
});

test('rounding yields unsigned zero while missing values never acquire a sign or unit', () => {
  for (const n of [-0, -0.001, 0, 0.001]) {
    assert.equal(fmtPct(n), '0.00%');
    assert.equal(fmtSigned(n, 1, ' pp'), '0.0 pp');
    assert.equal(fmtSignedMoney(n), '$0.00');
    assert.equal(fmtCompact(n), '0');
  }
  for (const n of [null, undefined, '', NaN, Infinity]) {
    assert.equal(fmtSigned(n, 2, ' pp'), '—');
    assert.equal(fmtPct(n), '—');
    assert.equal(tickLabel(n, '%'), '—');
    assert.equal(barPoint(n, 'red'), null);
  }
});

test('tick labels preserve integers, fractional ticks and sub-micro prices', () => {
  assert.equal(tickLabel(12000), '12,000');
  assert.equal(tickLabel(0.1 + 0.2, '%'), '0.3%');
  assert.equal(tickLabel(-0.05, ' pp'), '-0.05 pp');
  assert.equal(tickLabel(0.000001), '0.000001');
  assert.notEqual(tickLabel(1e-8), tickLabel(0));
});

test('bars round the free end and leave the zero edge flat in either orientation', () => {
  assert.deepEqual(barPoint(7, 'blue').itemStyle, { color: 'blue', borderRadius: [2, 2, 0, 0] });
  assert.deepEqual(barPoint(-7).itemStyle, { borderRadius: [0, 0, 2, 2] });
  assert.deepEqual(barPoint(7, 'blue', true).itemStyle.borderRadius, [0, 2, 2, 0]);
  assert.deepEqual(barPoint(-7, 'red', true).itemStyle.borderRadius, [2, 0, 0, 2]);
  assert.equal(barPoint(0).value, 0);
});

test('shared styling retains time gaps, custom labels, step curves and reference lines', () => {
  const format = (v) => fmtNum(v, 3);
  const data = [0, null, 2];
  const option = styleChart({
    xAxis: { type: 'category', data: ['a', 'b', 'c'] },
    yAxis: [{ type: 'value', axisLabel: { formatter: format }, splitLine: { show: false } }],
    series: [
      { type: 'line', step: 'end', connectNulls: false, data },
      { type: 'line', smooth: true, lineStyle: { type: 'dashed' }, data },
      { type: 'bar', data },
    ],
    legend: { selected: { beta: false } },
    tooltip: { formatter: format, axisPointer: { type: 'line' } },
  }, theme);
  assert.equal(option.xAxis.axisLabel.fontFamily, theme.font);
  assert.equal(option.yAxis[0].axisLabel.formatter, format);
  assert.equal(option.yAxis[0].splitLine.show, false);
  assert.equal(option.legend.selected.beta, false);
  assert.equal(option.tooltip.formatter, format);
  assert.equal(option.tooltip.axisPointer.type, 'line');
  assert.equal(option.series[0].step, 'end');
  assert.equal(option.series[0].connectNulls, false);
  assert.equal(option.series[1].smooth, false);
  assert.equal(option.series[1].lineStyle.type, 'dashed');
  assert.deepEqual(option.series[2].data, [0, null, 2]);
});

test('technical studies retain their scales, line weights and volume widths', () => {
  const option = styleChart({
    yAxis: { type: 'log', min: 0.01 },
    series: [
      { type: 'candlestick' },
      { type: 'line', lineStyle: { width: 1.45 } },
      { type: 'bar', barWidth: '66%', yAxisIndex: 1 },
    ],
  }, theme);
  assert.equal(option.yAxis.type, 'log');
  assert.equal(option.yAxis.min, 0.01);
  assert.equal(option.series[1].lineStyle.width, 1.45);
  assert.equal(option.series[2].barWidth, '66%');
  assert.equal(option.series[2].yAxisIndex, 1);
});
