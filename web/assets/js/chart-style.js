// Presentation only. Series values, time alignment, units, step curves, reference
// levels, and axes used by overlays belong to the chart that defines them.
import { fmtNum, isNum } from './utils.js';

const list = (value) => value == null ? [] : Array.isArray(value) ? value : [value];

export function tickLabel(value, unit = '') {
  if (!isNum(value)) return '—';
  const number = Number(value);
  if (number && Math.abs(number) < 1e-6) return number.toExponential(2) + unit;
  return fmtNum(number, 6).replace(/\.?0+$/, '') + unit;
}

export function barPoint(value, color, horizontal = false) {
  if (!isNum(value)) return null;
  const n = Number(value);
  const radius = horizontal
    ? n < 0 ? [2, 0, 0, 2] : [0, 2, 2, 0]
    : n < 0 ? [0, 0, 2, 2] : [2, 2, 0, 0];
  return { value: n, itemStyle: { ...(color ? { color } : {}), borderRadius: radius } };
}

export function styleChart(option, tokens) {
  const { font, ink, dim, mute, grid, border, pointer, panel, shadow } = tokens;
  const text = { fontFamily: font, fontSize: 11.5, fontWeight: 450 };
  const series = list(option.series);
  const axes = [...list(option.xAxis), ...list(option.yAxis)];
  const cartesian = series.some((s) => ['line', 'bar', 'candlestick', 'scatter'].includes(s.type));
  const pureLine = cartesian && series.every((s) => s.type === 'line');
  for (const axis of axes) {
    if (!cartesian || axis.show === false) continue;
    const { axisLabel, splitLine, axisLine } = axis;
    axis.axisLabel = { hideOverlap: true, margin: 10, color: mute, ...axisLabel, ...text };
    if (axis.type === 'value' && !axis.axisLabel.formatter) {
      axis.axisLabel.formatter = (value) => tickLabel(value);
    }
    if (axis.name) axis.nameTextStyle = { ...axis.nameTextStyle, ...text, color: dim };
    if (splitLine && splitLine.show !== false) {
      splitLine.lineStyle = { color: grid, width: 1, type: [2, 3], ...(splitLine.lineStyle || {}) };
    }
    if (axisLine && axisLine.show !== false) {
      axisLine.lineStyle = { ...axisLine.lineStyle, color: border, width: 1 };
    }
    axis.axisTick ??= { show: false };
  }
  for (const key of list(option.legend)) {
    if (key.show === false || !cartesian) continue;
    const itemCount = Array.isArray(key.data) ? key.data.length : series.length;
    Object.assign(key, {
      type: key.type || (itemCount > 7 ? 'scroll' : 'plain'),
      icon: 'roundRect',
      itemGap: pureLine ? 14 : 12,
      itemWidth: pureLine ? 12 : 9,
      itemHeight: pureLine ? 3 : 7,
      pageIcons: { horizontal: ['M8 0L2 6L8 12L10 10L6 6L10 2Z', 'M2 0L8 6L2 12L0 10L4 6L0 2Z'] },
      left: 0, right: 0, pageIconSize: 11, pageIconColor: dim, pageIconInactiveColor: border,
      pageTextStyle: { ...text, color: mute }, inactiveColor: mute,
      textStyle: { ...text, color: dim, fontWeight: 500 },
    });
  }
  const tip = option.tooltip;
  if (tip && tip.show !== false) {
    tip.confine = true;
    tip.transitionDuration = 0.14;
    tip.backgroundColor = panel;
    tip.borderColor = border;
    tip.borderWidth = 1;
    tip.padding = [10, 13];
    tip.textStyle = { ...text, color: ink, fontSize: 12.5 };
    tip.extraCssText = `box-shadow:${shadow};border-radius:9px;font-variant-numeric:tabular-nums;line-height:1.7;`;
    if (tip.axisPointer) {
      const guide = { color: pointer, width: 1, type: [3, 3] };
      tip.axisPointer.lineStyle = guide;
      tip.axisPointer.crossStyle = guide;
      tip.axisPointer.shadowStyle = { color: tokens.band };
      tip.axisPointer.label = { ...tip.axisPointer.label, ...text, color: panel, backgroundColor: ink, padding: [5, 7] };
    }
  }
  // Keep primary, companion, and dashed/reference curves cleanly stratified by stroke weight.
  const technical = series.some((s) => s.type === 'candlestick' || s.id === 'price');
  const lineSeries = series.filter((s) => s.type === 'line' && !s.silent);
  const denseLines = lineSeries.length >= 4;
  let lineIdx = 0;
  for (const s of series) {
    if (s.type === 'line') {
      const stroke = s.lineStyle || {};
      const isDashed = stroke.type === 'dashed' || Array.isArray(stroke.type);
      const fine = technical || s.silent || stroke.opacity < 1;
      const defaultWidth = fine
        ? (stroke.width || 1.4)
        : isDashed
          ? (denseLines ? 1.3 : 1.4)
          : lineIdx === 0
            ? (denseLines ? 1.75 : 1.9)
            : (denseLines ? 1.45 : 1.55);
      const width = stroke.width ?? defaultWidth;
      s.lineStyle = {
        ...stroke,
        width,
        opacity: stroke.opacity ?? (isDashed ? 0.9 : 1),
        cap: 'round',
        join: s.step ? 'miter' : 'round',
      };
      if (!fine && lineSeries.length > 1) {
        s.emphasis = {
          focus: 'series',
          ...s.emphasis,
          lineStyle: { width: Number((width + 0.65).toFixed(2)), opacity: 1, ...(s.emphasis?.lineStyle || {}) },
        };
        s.blur ??= { lineStyle: { opacity: 0.22 }, itemStyle: { opacity: 0.22 } };
      } else if (!fine && !s.emphasis) {
        s.emphasis = { lineStyle: { width: Number((width + 0.5).toFixed(2)) } };
      }
      s.smooth = false;
      if (!s.silent) lineIdx += 1;
    } else if (s.type === 'bar' && !s.barWidth) {
      s.barCategoryGap ??= '32%';
      s.barGap ??= '18%';
      s.barMaxWidth ??= 22;
    }
  }
  return option;
}
