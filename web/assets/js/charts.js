import { styleChart, barPoint, tickLabel } from './chart-style.js';
import {
  cssVar,
  debounce,
  hexToRgba,
  fmtCompact,
  fmtNum,
  fmtPct,
  fmtPrice,
  isNum,
  num,
} from './utils.js';

const registry = new Map();
const live = new Set();

const FONT = cssVar('--numeric', "Inter, 'Noto Sans SC', sans-serif");

const C = {
  get panel() { return color('--panel'); },
  get text() { return color('--chart-text', '#e9eefb'); },
  get dim() { return color('--chart-dim', '#9aa9c1'); },
  get mute() { return color('--chart-mute', '#61718c'); },
  get border() { return color('--chart-border', 'rgba(126, 160, 214, 0.14)'); },
  get grid() { return color('--chart-grid', 'rgba(126, 160, 214, 0.075)'); },
};

// ResizeObserver also fires throughout a window drag. Keep container-only
// changes, but let a pending full resize handle them in one pass.
const resized = new Set();
const resizeContainers = debounce(() => {
  for (const el of resized) {
    if (el.isConnected && el.clientWidth) registry.get(el)?.resize();
  }
  resized.clear();
}, 150);
const resizeObserver = new ResizeObserver((entries) => {
  for (const entry of entries) resized.add(entry.target);
  resizeContainers();
});

function color(name, fallback) {
  return cssVar(name, fallback);
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

export function palette() {
  return ['blue', 'purple', 'gold', 'teal', 'pink', 'slate'].map((key) => color('--plot-' + key));
}

function chartTokens() {
  return {
    font: FONT, ink: C.text, dim: C.dim, mute: C.mute, grid: C.grid, border: C.border,
    pointer: color('--chart-pointer'), panel: color('--chart-tooltip-bg'),
    shadow: color('--chart-tooltip-shadow'), band: hexToRgba(color('--accent'), .065),
  };
}

function base() {
  return {
    backgroundColor: 'transparent',
    animation: true,
    textStyle: { fontFamily: FONT, color: C.dim, fontSize: 12 },
    animationDuration: 160,
    animationDurationUpdate: 150,
    animationEasing: 'cubicOut',
  };
}

function tooltip(extra = {}) {
  return { trigger: 'axis', axisPointer: { type: 'cross' }, ...extra };
}

// Keep label/value alignment and fixed-width figures consistent on hover.
function plotTip(title, rows) {
  const body = rows.map(([label, value, tint]) => {
    const style = tint ? ` style="color:${esc(tint)}"` : '';
    return `<div>${esc(label)}<b${style}>${esc(value)}</b></div>`;
  }).join('');
  return `<div class="plot-tip"><time>${esc(title)}</time>${body}</div>`;
}

function seriesTooltip(format, caption = '') {
  return tooltip({
    formatter: (items) => {
      const date = items[0]?.name || items[0]?.axisValueLabel || '';
      return plotTip(date + caption, items.map((item) => [item.seriesName, format(item.value), item.color]));
    },
  });
}

function legend(extra = {}) {
  return { top: 0, ...extra };
}

function categoryAxis(data, extra = {}) {
  return {
    type: 'category',
    data,
    boundaryGap: false,
    axisLine: { lineStyle: { color: C.border } },
    axisTick: { show: false },
    splitLine: { show: false },
    ...extra,
  };
}

function sparseDates(dates, maxLabels = 8) {
  const format = dateLabel(dates);
  return {
    interval: Math.max(0, Math.ceil(dates.length / maxLabels) - 1),
    formatter: format,
  };
}

function valueAxis(extra = {}) {
  return {
    type: 'value',
    scale: true,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: true },
    ...extra,
  };
}

function areaGradient(hex, top = 0.22) {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: hexToRgba(hex, top) },
      { offset: 1, color: hexToRgba(hex, 0) },
    ],
  };
}

function hasLargeSeries(option) {
  const series = Array.isArray(option?.series) ? option.series : option?.series ? [option.series] : [];
  return series.some((item) => Array.isArray(item?.data) && item.data.length > 600);
}

export function create(el, option, { onClick } = {}) {
  if (!el || !window.echarts) return null;
  const previous = registry.get(el);
  if (previous) {
    resizeObserver.unobserve(el);
    previous.dispose();
    live.delete(previous);
    registry.delete(el);
  }
  const chart = window.echarts.init(el, null, { renderer: 'canvas' });
  const settings = styleChart({ ...base(), ...option }, chartTokens());
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || hasLargeSeries(settings)) settings.animation = false;
  chart.setOption(settings, { notMerge: true });
  if (onClick) chart.on('click', onClick);
  registry.set(el, chart);
  live.add(chart);
  resizeObserver.observe(el);
  return chart;
}

export function linkAxes(group, charts) {
  for (const chart of charts) chart.group = group;
  window.echarts.connect(group);
}

export function replace(el, option, options) {
  return create(el, option, options);
}

export function clear(el) {
  if (!el) return;
  const chart = registry.get(el);
  if (chart) {
    resizeObserver.unobserve(el);
    try {
      chart.dispose();
    } catch {
      /* ignore */
    }
    live.delete(chart);
    registry.delete(el);
  }
  el.innerHTML = '';
}

export function disposeAll() {
  resizeContainers.cancel();
  resized.clear();
  for (const [el, chart] of registry.entries()) {
    resizeObserver.unobserve(el);
    try {
      chart.dispose();
    } catch {
      /* ignore */
    }
  }
  live.clear();
  registry.clear();
}

export function resizeAll() {
  resizeContainers.cancel();
  resized.clear();
  requestAnimationFrame(() => {
    for (const [el, chart] of registry.entries()) {
      if (el.isConnected && el.clientWidth) chart.resize();
    }
  });
}

export function sparkline(el, values, positive = true) {
  const clean = (values || []).map((v) => isNum(v) ? Number(v) : null);
  if (clean.filter(isNum).length < 2) return null;
  const hex = positive == null ? palette()[0] : color(positive ? '--up' : '--down');
  return create(el, {
    animation: false,
    grid: { left: 0, right: 0, top: 6, bottom: 1 },
    xAxis: { type: 'category', show: false, boundaryGap: false, data: clean.map((_, index) => index) },
    yAxis: { type: 'value', show: false, scale: true },
    series: [
      {
        type: 'line',
        data: clean,
        connectNulls: false,
        symbol: 'none',
        silent: true,
        lineStyle: { width: 1.5, color: hex },
        areaStyle: { color: areaGradient(hex, 0.18) },
      },
    ],
  });
}

// Keep a neutral centre and use the user's rise/fall convention for the two tails.
function heatColor(change) {
  const key = Number(change) >= 0 ? '--chart-up' : '--chart-down';
  const base = color(key).slice(1);
  const t = Math.min(1, Math.sqrt(Math.abs(Number(change)) / 4));
  const rgb = [69, 76, 94].map((from, i) => {
    const to = parseInt(base.slice(i * 2, i * 2 + 2), 16);
    return Math.round(from + (to - from) * t);
  });
  return `rgb(${rgb.join(',')})`;
}

export function treemap(el, items, { onSelect } = {}) {
  const points = (items || []).filter((item) => isNum(item.market_cap) && isNum(item.change_pct));
  if (!points.length) return null;
  const totalCap = points.reduce((sum, item) => sum + Math.max(Number(item.market_cap), 1), 0);
  const data = points.map((item) => ({
    name: item.symbol,
    value: Math.max(Number(item.market_cap), 1),
    symbol: item.symbol,
    company: item.name,
    change: Number(item.change_pct),
    industry: item.industry,
    cap: Number(item.market_cap),
    share: Math.max(Number(item.market_cap), 1) / (totalCap || 1),
    itemStyle: { color: heatColor(item.change_pct) },
  }));
  return create(
    el,
    {
      animation: false,
      tooltip: {
        trigger: 'item',
        backgroundColor: color('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
        borderColor: color('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
        borderWidth: 1,
        padding: [9, 12],
        textStyle: { color: C.text, fontSize: 12.5, fontFamily: FONT },
        extraCssText: `box-shadow: ${color('--chart-tooltip-shadow', '0 18px 44px rgba(0,0,0,.45)')}; border-radius: 10px;`,
        formatter: (params) => {
          const item = params.data || {};
          const tone = Number(item.change) >= 0 ? color('--up') : color('--down');
          return `
            <div style="min-width:132px;font-family:${FONT};font-size:12px;line-height:1.8">
              <div style="color:${C.text};font-size:13px;font-weight:600">${esc(item.symbol)} · ${fmtPct(item.share * 100, 2, false)}</div>
              <div style="color:${C.mute}">${esc(item.company || '')}</div>
              <div style="color:${C.mute}">${esc(item.industry || '行业未分类')}</div>
              <div style="display:flex;justify-content:space-between;gap:18px;margin-top:3px"><span style="color:${C.mute}">涨跌幅</span><span style="color:${tone}">${fmtPct(item.change)}</span></div>
              <div style="display:flex;justify-content:space-between;gap:18px"><span style="color:${C.mute}">总市值</span><span style="color:${C.text}">${fmtCompact(item.cap)}美元</span></div>
            </div>`;
        },
      },
      series: [
        {
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          width: '100%',
          height: '100%',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          label: {
            show: true,
            position: 'inside', padding: 0, align: 'center', verticalAlign: 'middle',
            formatter: ({ data: item }) => {
              if (!item?.symbol) return '';
              const side = Math.sqrt(item.share * el.clientWidth * el.clientHeight);
              if (side < Math.max(25, item.symbol.length * 9 + 8)) return '';
              if (side < 68) return `{small|${item.symbol}}`;
              return `{${side >= 110 ? 'large' : 'sym'}|${item.symbol}}\n{pct|${fmtPct(item.change)}}`;
            },
            rich: {
              large: { color: '#fff', fontFamily: 'Inter', fontSize: 19, fontWeight: 700, lineHeight: 24 },
              sym: { color: '#fff', fontFamily: 'Inter', fontSize: 14, fontWeight: 640, lineHeight: 19 },
              small: { color: '#fff', fontFamily: 'Inter', fontSize: 10, fontWeight: 600 },
              pct: { color: '#fff', fontFamily: 'Inter', fontSize: 12, lineHeight: 16 },
            },
          },
          // ECharts gives the rich text box the full height of its tile.
          // Offset the first text line by half of the unused space.
          labelLayout: ({ rect, labelRect }) => ({
            x: rect.x + rect.width / 2, y: rect.y + rect.height - labelRect.height / 2,
            align: 'center', verticalAlign: 'middle', hideOverlap: true,
          }),
          upperLabel: { show: false },
          itemStyle: { borderColor: color('--chart-gap', '#070d17'), borderWidth: 0, gapWidth: 2 },
          emphasis: { itemStyle: { borderColor: color('--accent', '#5ad1ff'), borderWidth: 2 } },
          levels: [{ itemStyle: { borderWidth: 0, gapWidth: 2 } }],
          data,
        },
      ],
    },
    {
      onClick: (params) => {
        if (onSelect && params?.data?.symbol) onSelect(params.data.symbol);
      },
    },
  );
}

export function normalizedEtfChart(el, sparklines, dates, details) {
  const entries = Object.entries(sparklines || {}).filter(([, values]) => Array.isArray(values) && values.length > 2);
  if (!entries.length || !dates.length || entries.some(([key, series]) => !details?.[key] || dates.length !== series.length)) return null;
  const colors = palette();
  const series = entries.map(([symbol, values], index) => {
    const baseValue = Number(values.find((value) => isNum(value) && Number(value) !== 0) || values[0]);
    const normalized = values.map((value) => (isNum(value) && baseValue ? Number(((Number(value) / baseValue) * 100).toFixed(2)) : null));
    return {
      name: details[symbol].symbol,
      type: 'line',
      data: normalized,
      smooth: false,
      symbol: 'none',
      lineStyle: { color: colors[index % colors.length] },
      itemStyle: { color: colors[index % colors.length] },
      emphasis: { focus: 'series' },
      ...(index === 0
        ? { markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: C.border, type: 'dashed' }, data: [{ yAxis: 100 }] } }
        : {}),
    };
  });
  return create(el, {
    tooltip: seriesTooltip((v) => fmtNum(v), ' · 起点 100'),
    legend: legend({ top: 0 }),
    grid: { left: 6, right: 32, top: 42, bottom: 5, containLabel: true },
    xAxis: categoryAxis(dates, {
      axisLabel: { ...sparseDates(dates, 6) },
      axisLine: { show: false },
    }),
    yAxis: valueAxis(),
    series,
  });
}

export function candles(
  el,
  {
    bars = [],
    indicators = {},
    indicatorParams = null,
    intraday = false,
    range = '1Y',
    interval = null,
    overlays = {},
    legendEl = null,
    zoom = null,
    onZoom = null,
  } = {},
) {
  // Keep one slot per source bar, including gaps: every indicator uses this index.
  const data = Array.isArray(bars) ? Array.from(bars, (bar) => bar || {}) : [];
  if (!el || !data.length) return null;
  // The API may omit the whole object or individual keys: normalize each one independently.
  const indicatorDefaults = {
    ma_periods: [5, 20, 50, 200],
    macd_fast: 12, macd_slow: 26, macd_signal: 9,
    rsi_period: 14, bb_period: 20, bb_mult: 2,
    kc_period: 20, kc_atr_period: 20, kc_mult: 2,
    donchian_period: 20, regression_period: 60, regression_mult: 2,
    vwap_period: 20, vwap_mult: 2,
    adaptive_period: 10, adaptive_fast: 2, adaptive_slow: 30,
    adaptive_atr_period: 14, adaptive_mult: 1.5,
    supertrend_period: 10, supertrend_mult: 3,
    kama_period: 10, kama_fast: 2, kama_slow: 30,
    adx_period: 14, stoch_period: 14, stoch_k: 3, stoch_d: 3,
    cmf_period: 20, atr_period: 14,
    squeeze_bb_period: 20, squeeze_bb_mult: 2,
    squeeze_kc_period: 20, squeeze_kc_mult: 1.5,
    squeeze_momentum_period: 20,
  };
  const rawParams = indicatorParams && typeof indicatorParams === 'object' ? indicatorParams : {};
  const P = { ...indicatorDefaults };
  Object.keys(indicatorDefaults).forEach((key) => {
    if (key === 'ma_periods') return;
    const value = Number(rawParams[key]);
    if (Number.isFinite(value) && value > 0) P[key] = value;
  });
  // Never parseInt the list: periods are array entries, not one scalar.
  const rawPeriods = Array.isArray(rawParams.ma_periods) ? rawParams.ma_periods : [];
  const periods = rawPeriods
    .map((period) => Number(period))
    .filter((period) => Number.isFinite(period) && period > 0);
  P.ma_periods = periods.length ? periods : indicatorDefaults.ma_periods.slice();
  const prefs = {
    ma: false, macd: false, rsi: false, levels: false, fib: false, log: false,
    channel: 'none', trend: 'none', study: 'none', ...overlays,
  };
  const up = color('--chart-up');
  const down = color('--chart-down');
  const [accent, violet, gold, teal, pink] = palette();
  const width = el.clientWidth || window.innerWidth || 800;
  const mobile = width < 540;
  const logScale = !intraday && Boolean(prefs.log);
  const dates = data.map((bar) => String(bar.t ?? ''));
  const actualInterval = String(interval ?? (intraday ? '1m' : '1d')).toLowerCase();
  const timeInterval = /^(?:\d+(?:s|m|h|min|hour)|intraday|minute|hour|hourly)$/.test(actualInterval);
  const multiSession = new Set(dates.filter(Boolean).map((date) => date.slice(0, 10))).size > 1;
  const labelFormatter = (value) => {
    const text = String(value ?? '');
    const time = text.match(/[T ](\d{2}:\d{2})/);
    if (timeInterval && time) return multiSession ? `${text.slice(5, 10)} ${time[1]}` : time[1];
    if (['3Y', '5Y', 'MAX'].includes(range)) return text.slice(0, 7);
    return text.length >= 10 ? text.slice(5, 10) : text;
  };
  const empty = data.map(() => null);
  const aligned = (values, price = false) => (
    Array.isArray(values) && values.length === data.length
      ? data.map((bar, index) => {
          const value = num(values[index]);
          return isNum(bar.c) && value !== null && (!price || !logScale || value > 0) ? value : null;
        })
      : null
  );
  const maPalette = [teal, gold, pink, violet];
  const maDefs = !intraday && prefs.ma
    ? P.ma_periods.map((period, index) => ({
        name: `MA${period}`,
        color: maPalette[index % maPalette.length],
        values: aligned(indicators?.[`ma${period}`], true),
      })).filter((item) => item.values)
    : [];
  const volMaDefs = !intraday && prefs.ma
    ? [
        { name: 'VMA5', color: gold, values: aligned(indicators?.vol_ma5) },
        { name: 'VMA20', color: accent, values: aligned(indicators?.vol_ma20) },
      ].filter((item) => item.values)
    : [];
  const channelDefs = {
    bb: { name: '布林', color: accent },
    kc: { name: '肯特纳', color: teal },
    donchian: { name: '唐奇安', color: gold },
    regression: { name: '回归', color: violet },
    vwap: { name: '量价', color: teal },
    adaptive: { name: '自适应', color: violet },
  };
  const channelKey = prefs.channel ?? 'bb';
  const channel = !intraday && Object.hasOwn(channelDefs, channelKey)
    ? {
        ...channelDefs[channelKey],
        mid: aligned(indicators?.[channelKey]?.mid, true),
        upper: aligned(indicators?.[channelKey]?.upper, true),
        lower: aligned(indicators?.[channelKey]?.lower, true),
      }
    : null;
  const channelFields = channel ? [
    { name: '中', values: channel.mid },
    { name: '上', values: channel.upper },
    { name: '下', values: channel.lower },
  ] : [];
  const unsignedPct = (value) => fmtPct(value, 2, false);
  const ratio = (value) => fmtNum(value, 2);
  const channelExtras = !channel ? [] : channelKey === 'bb' ? [
    { name: '带宽', values: aligned(indicators?.bb?.width), format: unsignedPct },
    { name: '%B（比值）', values: aligned(indicators?.bb?.percent_b), format: ratio },
  ] : channelKey === 'regression' ? [
    { name: '斜率（价格/期）', values: aligned(indicators?.regression?.slope), format: ratio },
    { name: 'R²', values: aligned(indicators?.regression?.r2), format: ratio },
  ] : channelKey === 'adaptive' ? [
    { name: 'ER（比值）', values: aligned(indicators?.adaptive?.er), format: ratio },
  ] : [];
  const supertrend = !intraday && prefs.trend === 'supertrend' ? {
    up: aligned(indicators?.supertrend?.up, true),
    down: aligned(indicators?.supertrend?.down, true),
    line: aligned(indicators?.supertrend?.line, true),
    direction: aligned(indicators?.supertrend?.direction),
  } : null;
  const kamaValues = !intraday && prefs.trend === 'kama' ? aligned(indicators?.[`kama${P.kama_period}`], true) : null;
  const rsiValues = !intraday && prefs.rsi ? aligned(indicators?.[`rsi${P.rsi_period}`]) : null;
  const macd = !intraday && prefs.macd && indicators?.macd ? {
    dif: aligned(indicators.macd.dif) || empty,
    dea: aligned(indicators.macd.dea) || empty,
    hist: aligned(indicators.macd.hist) || empty,
  } : null;
  const studyDefs = {
    adx: {
      title: `ADX (${P.adx_period})   {b|ADX}  {e|+DI}  {f|−DI}`,
      name: `ADX (${P.adx_period}) · 0–100`, limits: [0, 100], refs: [25],
      fields: [
        { name: 'ADX', raw: indicators?.adx?.adx, color: accent },
        { name: '+DI', raw: indicators?.adx?.plus_di, color: up },
        { name: '−DI', raw: indicators?.adx?.minus_di, color: down },
      ],
    },
    stochastic: {
      title: `Slow Stoch (${P.stoch_period},${P.stoch_k},${P.stoch_d})   {b|K}  {c|D}`,
      name: `Stoch (${P.stoch_period},${P.stoch_k},${P.stoch_d}) · 0–100`, limits: [0, 100], refs: [20, 80],
      fields: [
        { name: 'K', raw: indicators?.stochastic?.k, color: accent },
        { name: 'D', raw: indicators?.stochastic?.d, color: gold },
      ],
    },
    cmf: {
      title: `CMF (${P.cmf_period}) · 比值`, name: `CMF (${P.cmf_period}) · 比值`, refs: [0],
      fields: [{ name: `CMF${P.cmf_period}`, raw: indicators?.[`cmf${P.cmf_period}`], color: teal }],
    },
    obv: {
      title: 'OBV · 累积量（股）', name: 'OBV · 股',
      fields: [{ name: 'OBV', raw: indicators?.obv, color: violet, format: (value) => fmtCompact(value) }],
    },
    atr: {
      title: `ATR% (${P.atr_period}) · 相对收盘价`, name: `ATR% (${P.atr_period})`,
      fields: [{ name: 'ATR%', raw: indicators?.atr_pct, color: gold, format: unsignedPct }],
    },
    squeeze: {
      title: `Squeeze (BB${P.squeeze_bb_period}/KC${P.squeeze_kc_period})   {c|收缩}  {a|未收缩}`,
      name: 'Squeeze · 价格差', refs: [0],
      fields: [{ name: '动能', raw: indicators?.squeeze?.momentum, color: accent }],
    },
  };
  const study = !intraday && Object.hasOwn(studyDefs, prefs.study) ? studyDefs[prefs.study] : null;
  const studyFields = study ? study.fields.map((field) => ({ ...field, values: aligned(field.raw) || empty })) : [];
  const squeezeOn = study && prefs.study === 'squeeze' ? aligned(indicators?.squeeze?.on) || empty : null;

  const trendAt = (index) => {
    if (supertrend) {
      const value = supertrend.line?.[index] ?? supertrend.up?.[index] ?? supertrend.down?.[index];
      const direction = supertrend.direction?.[index];
      const label = direction > 0 ? '上行' : direction < 0 ? '下行' : '';
      return { name: 'Supertrend', value, label, color: direction > 0 ? up : direction < 0 ? down : C.dim };
    }
    return prefs.trend === 'kama' ? { name: `KAMA${P.kama_period}`, value: kamaValues?.[index], label: '', color: gold } : null;
  };
  const changeAt = (index) => {
    const close = num(data[index]?.c);
    const previous = num(data[index - 1]?.c);
    return close !== null && previous !== null && previous !== 0 ? (close / previous - 1) * 100 : null;
  };
  const indexAt = (raw) => {
    if (raw === undefined || raw === null) return -1;
    const byDate = dates.indexOf(String(raw));
    return byDate >= 0 ? byDate : isNum(raw) ? Math.round(Number(raw)) : -1;
  };
  const tooltipIndex = (params) => {
    const items = Array.isArray(params) ? params : params ? [params] : [];
    const item = items.find((entry) => entry.seriesType !== 'custom' && Number.isInteger(entry.dataIndex));
    return item ? item.dataIndex : indexAt(items[0]?.axisValue);
  };
  const legendMetric = (name, text, tint) => (
    `<span class="cl-ma"><i style="background:${esc(tint)}"></i>${esc(name)} <b>${esc(text)}</b></span>`
  );
  const paintLegend = (index, live) => {
    if (!legendEl) return;
    const bar = data[index];
    if (!bar) return;
    const changePct = changeAt(index);
    const toneClass = changePct === null ? 'flat' : changePct > 0 ? 'pos' : changePct < 0 ? 'neg' : 'flat';
    const bits = [`<span class="cl-date">${esc(bar.t ?? '—')}${live ? '' : ' · 最新'}</span>`];
    if (intraday) {
      bits.push(`<span>价 <b>${fmtPrice(bar.c)}</b></span>`);
    } else {
      bits.push(`<span>开 <b>${fmtPrice(bar.o)}</b></span>`);
      bits.push(`<span>高 <b>${fmtPrice(bar.h)}</b></span>`);
      bits.push(`<span>低 <b>${fmtPrice(bar.l)}</b></span>`);
      bits.push(`<span>收 <b>${fmtPrice(bar.c)}</b></span>`);
    }
    bits.push(`<span class="${toneClass}"><b>${fmtPct(changePct)}</b></span>`);
    if (isNum(bar.v)) bits.push(`<span>量 <b>${fmtCompact(bar.v)}</b></span>`);
    if (!intraday) {
      maDefs.forEach((item) => {
        if (isNum(item.values[index])) bits.push(legendMetric(item.name, fmtPrice(item.values[index]), item.color));
      });
      if (channel) {
        const text = channelFields.map((field) => `${field.name} ${fmtPrice(field.values?.[index])}`).join(' / ');
        bits.push(legendMetric(channel.name, text, channel.color));
      }
      const trend = trendAt(index);
      if (trend) bits.push(legendMetric(trend.name, `${trend.label} ${fmtPrice(trend.value)}`.trim(), trend.color));
      if (isNum(rsiValues?.[index])) bits.push(legendMetric(`RSI(${P.rsi_period})`, fmtNum(rsiValues[index], 1), violet));
    }
    legendEl.innerHTML = bits.join('');
  };
  const bindLegend = (chart) => {
    if (!chart || !legendEl) return;
    paintLegend(data.length - 1, false);
    chart.on('updateAxisPointer', (event) => {
      const axis = event?.axesInfo?.find((info) => info.axisDim === 'x') || event?.axesInfo?.[0];
      const index = indexAt(axis?.value);
      if (index >= 0 && index < data.length) paintLegend(index, true);
    });
    chart.on('globalout', () => paintLegend(data.length - 1, false));
  };
  const tooltipRow = (name, text, tint = C.text) => (
    `<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><span style="color:${esc(C.mute)}">${esc(name)}</span><span style="color:${esc(tint)};overflow-wrap:anywhere">${esc(text)}</span></div>`
  );
  const tooltipBox = (date, rows) => {
    const currentWidth = el.clientWidth || width;
    const small = currentWidth < 540;
    return `<div style="max-width:${Math.max(160, Math.min(currentWidth - 40, small ? 280 : 380))}px;font-family:${FONT};font-size:${small ? 11 : 12}px;line-height:1.65;white-space:normal"><div style="color:${esc(C.mute)};margin-bottom:3px;overflow-wrap:anywhere">${esc(date ?? '—')}</div>${rows.join('')}</div>`;
  };
  const metricText = (fields, index, format = ratio) => fields
    .filter((field) => isNum(field.values?.[index]))
    .map((field) => `${field.name} ${(field.format || format)(field.values[index])}`)
    .join(' · ');

  if (intraday) {
    el.style.height = '450px';
    const values = data.map((bar) => num(bar.c));
    const valid = values.filter(isNum);
    const hex = valid.length && valid[valid.length - 1] < valid[0] ? down : up;
    const chart = create(el, {
      animation: false,
      tooltip: tooltip({
        formatter: (params) => {
          const bar = data[tooltipIndex(params)];
          return bar ? tooltipBox(bar.t, [tooltipRow('价格', fmtPrice(bar.c))]) : '';
        },
      }),
      grid: { left: 8, right: 14, top: 16, bottom: 8, containLabel: true },
      xAxis: categoryAxis(dates, { axisLabel: { fontSize: mobile ? 11 : 11.5, formatter: labelFormatter }, boundaryGap: false }),
      yAxis: valueAxis({ axisLabel: { formatter: (value) => fmtPrice(value) } }),
      series: [{
        name: '价格', type: 'line', data: values, smooth: false, symbol: 'none', connectNulls: false,
        lineStyle: { width: 1.7, color: hex }, areaStyle: { color: areaGradient(hex, 0.16) },
      }],
    });
    bindLegend(chart);
    return chart;
  }

  const candleData = data.map((bar) => {
    const values = [bar.o, bar.c, bar.l, bar.h].map(num);
    return values.every((value) => value !== null && (!logScale || value > 0)) ? values : [null, null, null, null];
  });
  const lastClose = num(data[data.length - 1]?.c);
  const keyLevels = (() => {
    if (!prefs.levels || !lastClose) return [];
    const tail = data.slice(-180);
    const pivotValues = [];
    for (let index = 3; index < tail.length - 3; index += 1) {
      const high = num(tail[index]?.h);
      const low = num(tail[index]?.l);
      if (high === null || low === null) continue;
      const window = tail.slice(index - 3, index + 4);
      if (window.every((bar) => num(bar?.h) !== null && Number(bar.h) <= high)) pivotValues.push({ value: high, side: 'resistance' });
      if (window.every((bar) => num(bar?.l) !== null && Number(bar.l) >= low)) pivotValues.push({ value: low, side: 'support' });
    }
    const tolerance = lastClose * 0.004;
    const merged = [];
    pivotValues
      .filter((item) => Number.isFinite(item.value) && Math.abs(item.value / lastClose - 1) <= 0.1)
      .sort((a, b) => a.value - b.value)
      .forEach((item) => {
        const last = merged[merged.length - 1];
        if (last && Math.abs(item.value - last.value) <= tolerance) {
          last.value = (last.value + item.value) / 2;
        } else {
          merged.push({ ...item });
        }
      });
    const supports = merged.filter((item) => item.value < lastClose * 0.997).sort((a, b) => b.value - a.value).slice(0, 2)
      .map((item, index) => ({ ...item, side: 'support', label: `S${index + 1}` }));
    const resistances = merged.filter((item) => item.value > lastClose * 1.003).sort((a, b) => a.value - b.value).slice(0, 2)
      .map((item, index) => ({ ...item, side: 'resistance', label: `R${index + 1}` }));
    return [...supports, ...resistances];
  })();
  const fibRetracement = (() => {
    if (!prefs.fib || intraday) return null;
    const span = Math.min(180, data.length);
    let high = null;
    let low = null;
    let highIndex = -1;
    let lowIndex = -1;
    for (let index = data.length - span; index < data.length; index += 1) {
      const bar = data[index];
      const highValue = num(bar?.h);
      const lowValue = num(bar?.l);
      if (highValue !== null && (high === null || highValue >= high)) {
        high = highValue;
        highIndex = index;
      }
      if (lowValue !== null && (low === null || lowValue <= low)) {
        low = lowValue;
        lowIndex = index;
      }
    }
    if (high === null || low === null || high <= low) return null;
    // 低点先出现视为上行波段（从高点向下回撤），反之从低点向上回撤。
    const direction = lowIndex <= highIndex ? 'up' : 'down';
    const rangeValue = high - low;
    return {
      high,
      low,
      direction,
      levels: [0.236, 0.382, 0.5, 0.618, 0.786].map((ratio) => ({
        ratio,
        value: direction === 'up' ? high - rangeValue * ratio : low + rangeValue * ratio,
      })),
    };
  })();
  const volumeData = data.map((bar) => ({
    value: isNum(bar.c) ? num(bar.v) : null,
    itemStyle: { color: isNum(bar.o) && isNum(bar.c) ? (Number(bar.c) >= Number(bar.o) ? up : down) : C.mute, opacity: 0.45 },
  }));
  // Fixed shared margins, not containLabel: large OBV/volume labels cannot shift x pixels.
  const plotLeft = mobile ? 12 : 18;
  const plotRight = mobile ? 58 : 70;
  const grids = [];
  const titles = [];
  const yAxes = [];
  let cursor = 22;
  const compactAxis = (value) => fmtCompact(value, mobile ? 0 : 1);
  const priceAxis = (value) => Math.abs(Number(value)) >= 100000 ? compactAxis(value) : fmtPrice(value);
  const addPane = (height, title, formatter, extra = {}) => {
    const index = grids.length;
    grids.push({ left: plotLeft, right: plotRight, top: cursor, height, containLabel: false });
    titles.push({
      text: title, left: plotLeft, top: cursor - 20, padding: 0,
      textStyle: {
        color: C.dim, fontSize: mobile ? 11 : 12, fontFamily: FONT, fontWeight: 500,
        width: Math.max(160, width - plotLeft - plotRight), overflow: 'truncate',
        rich: { a: { color: C.mute }, b: { color: accent }, c: { color: gold }, d: { color: violet }, e: { color: up }, f: { color: down } },
      },
    });
    yAxes.push(valueAxis({
      gridIndex: index, position: 'right', splitNumber: index === 0 ? 4 : 2,
      axisLabel: {
        color: C.mute, fontSize: mobile ? 11 : 12, fontFamily: FONT,
        width: plotRight - 10, overflow: 'truncate', margin: 8, hideOverlap: true, formatter,
      },
      axisPointer: { label: { formatter: (params) => formatter(params.value) } },
      ...extra,
    }));
    cursor += height + 32;
    return index;
  };
  const mainTitle = ['价格', logScale ? '对数' : '', fibRetracement ? '黄金分割' : '', channel?.name, supertrend ? 'Supertrend' : kamaValues ? `KAMA${P.kama_period}` : '', maDefs.length ? 'MA' : ''].filter(Boolean).join(' · ');
  addPane(330, mainTitle, priceAxis);
  addPane(65, `成交量 · 股${volMaDefs.length ? '   {c|VMA5}  {b|VMA20}' : ''}`, compactAxis, { min: 0, splitLine: { show: false } });
  const macdGrid = macd ? addPane(110, `MACD (${P.macd_fast},${P.macd_slow},${P.macd_signal})   {b|DIF}  {c|DEA} · 柱×2`, compactAxis, { scale: false }) : -1;
  const rsiGrid = rsiValues ? addPane(110, `RSI(${P.rsi_period}) · 30 / 70`, (value) => fmtNum(value, 0), { min: 0, max: 100 }) : -1;
  const studyGrid = study ? addPane(110, study.title,
    prefs.study === 'atr' ? (value) => fmtPct(value, 1, false) : ['adx', 'stochastic'].includes(prefs.study) ? (value) => fmtNum(value, 0) : prefs.study === 'cmf' ? ratio : compactAxis,
    study.limits ? { min: study.limits[0], max: study.limits[1] } : prefs.study === 'atr' ? { min: 0 } : { scale: prefs.study === 'obv' },
  ) : -1;
  // Last pane's labels, a gap, and the slider all have their own vertical space.
  el.style.height = `${cursor - 32 + 60}px`;
  if (logScale) {
    yAxes[0] = {
      ...yAxes[0], type: 'log', logBase: 10,
      min: ({ min }) => isNum(min) && min > 0 ? min * 0.98 : 0.98,
      max: ({ max }) => isNum(max) && max > 0 ? max * 1.02 : 1.02,
    };
  }
  const xAxes = grids.map((_, index) => categoryAxis(dates, {
    gridIndex: index, boundaryGap: true,
    axisLabel: index === grids.length - 1 ? { fontSize: mobile ? 11 : 11.5, formatter: labelFormatter, hideOverlap: true } : { show: false },
    axisLine: index === grids.length - 1 ? { lineStyle: { color: C.border } } : { show: false },
    axisPointer: { show: true, snap: true, label: { show: index === grids.length - 1 } },
  }));
  const referenceLines = (values, showLabel = true) => ({
    silent: true, symbol: 'none',
    label: { show: showLabel, color: C.mute, fontSize: 11, fontFamily: FONT, position: 'insideEndTop' },
    lineStyle: { color: C.mute, opacity: 0.45, type: 'dashed' },
    data: values.map((value) => ({ yAxis: value })),
  });
  const series = [{
    name: 'K线', type: 'candlestick', data: candleData, xAxisIndex: 0, yAxisIndex: 0, z: 3,
    itemStyle: {
      color: hexToRgba(up, 0.86), color0: hexToRgba(down, 0.86),
      borderColor: up, borderColor0: down, borderWidth: 1.1,
    },
    emphasis: { itemStyle: { borderWidth: 1.4 } },
    markLine: {
      silent: true,
      symbol: 'none',
      data: [
        ...keyLevels.map((item) => ({
          yAxis: item.value,
          label: {
            show: item.label.endsWith('1'),
            position: item.side === 'support' ? 'insideStartBottom' : 'insideStartTop',
            formatter: `${item.label} ${fmtPrice(item.value)}`,
            color: item.side === 'support' ? up : down,
            fontSize: 11,
            fontFamily: FONT,
            padding: [1, 3],
          },
          lineStyle: {
            color: item.side === 'support' ? up : down,
            opacity: 0.32,
            width: 0.9,
            type: [4, 4],
          },
        })),
        ...(fibRetracement?.levels || []).map((item) => ({
          yAxis: item.value,
          label: {
            show: true,
            position: 'insideEndBottom',
            formatter: `${fmtNum(item.ratio * 100, 1)}% ${fmtPrice(item.value)}`,
            color: gold,
            fontSize: 11,
            fontFamily: FONT,
            padding: [0, 3],
          },
          lineStyle: {
            color: gold,
            opacity: item.ratio === 0.618 ? 0.6 : 0.32,
            width: item.ratio === 0.618 ? 1.1 : 0.8,
            type: [6, 4],
          },
        })),
        ...(lastClose !== null ? [{
          yAxis: lastClose,
          label: {
            show: true,
            position: 'insideEndTop',
            formatter: fmtPrice(lastClose),
            color: color('--panel', '#fff'),
            backgroundColor: lastClose >= Number(data[data.length - 2]?.c) ? up : down,
            padding: [2, 5],
            borderRadius: 3,
            fontSize: 11,
            fontWeight: 600,
            fontFamily: FONT,
          },
          lineStyle: {
            color: lastClose >= Number(data[data.length - 2]?.c) ? up : down,
            opacity: 0.55,
            width: 1,
            type: [2, 3],
          },
        }] : []),
      ],
    },
  }];
  const addLine = (name, values, grid, tint, extra = {}) => {
    if (!values) return;
    const { lineStyle, ...rest } = extra;
    series.push({
      name, type: 'line', data: values, xAxisIndex: grid, yAxisIndex: grid,
      smooth: false, symbol: 'none', connectNulls: false, clip: true,
      itemStyle: { color: tint }, lineStyle: { width: 1.2, color: tint, opacity: 0.9, ...lineStyle },
      ...rest,
    });
  };
  if (channel) {
    if (channel.upper && channel.lower) {
      series.push({
        name: `${channel.name} 区间`, type: 'custom', coordinateSystem: 'cartesian2d',
        xAxisIndex: 0, yAxisIndex: 0, z: 1, clip: true, silent: true, progressive: 0,
        tooltip: { show: false }, emphasis: { disabled: true },
        dimensions: ['x', 'upper', 'lower', 'previousX', 'previousUpper', 'previousLower'],
        encode: { x: [0, 3], y: [1, 2, 4, 5], tooltip: [] },
        // Rolling endpoints are used as delivered, never a regression refit over visible bars.
        data: data.map((_, index) => [
          index, channel.upper[index], channel.lower[index],
          index > 0 ? index - 1 : null,
          index > 0 ? channel.upper[index - 1] : null,
          index > 0 ? channel.lower[index - 1] : null,
        ]),
        renderItem: (params, api) => {
          const x = api.value(0);
          const upper = api.value(1);
          const lower = api.value(2);
          const previousX = api.value(3);
          const previousUpper = api.value(4);
          const previousLower = api.value(5);
          const bounds = [upper, lower, previousUpper, previousLower];
          if (!Number.isFinite(x) || !Number.isFinite(previousX) || previousX !== x - 1
            || !bounds.every((value) => Number.isFinite(value) && (!logScale || value > 0))
            || upper < lower || previousUpper < previousLower) return null;
          // Transform each boundary independently, so log axes never use stacked distances.
          const points = [
            api.coord([previousX, previousUpper]), api.coord([x, upper]),
            api.coord([x, lower]), api.coord([previousX, previousLower]),
          ];
          if (!points.every((point) => point.every(Number.isFinite))) return null;
          return { type: 'polygon', silent: true, shape: { points }, style: { fill: channel.color, opacity: 0.07 } };
        },
      });
    }
    addLine(`${channel.name} 中轨`, channel.mid, 0, channel.color, { z: 2, lineStyle: { width: 1.1 } });
    addLine(`${channel.name} 上轨`, channel.upper, 0, channel.color, { z: 2, lineStyle: { width: 0.8, opacity: 0.65 } });
    addLine(`${channel.name} 下轨`, channel.lower, 0, channel.color, { z: 2, lineStyle: { width: 0.8, opacity: 0.65 } });
  }
  maDefs.forEach((item) => addLine(item.name, item.values, 0, item.color, { z: 4, lineStyle: { width: 1.1, opacity: 0.85 } }));
  if (supertrend) {
    addLine('Supertrend 上行', supertrend.up, 0, up, { z: 5, lineStyle: { width: 1.7 } });
    addLine('Supertrend 下行', supertrend.down, 0, down, { z: 5, lineStyle: { width: 1.7 } });
  }
  addLine(`KAMA${P.kama_period}`, kamaValues, 0, gold, { z: 5, lineStyle: { width: 1.6 } });
  series.push({
    name: '成交量', type: 'bar', data: volumeData, xAxisIndex: 1, yAxisIndex: 1,
    barWidth: '62%', itemStyle: { borderRadius: [1, 1, 0, 0] },
  });
  volMaDefs.forEach((item) => addLine(item.name, item.values, 1, item.color, { lineStyle: { width: 0.9, opacity: 0.65 } }));
  if (macd) {
    series.push({
      name: 'MACD', type: 'bar',
      // The API histogram already is 2 * (DIF - DEA).
      data: macd.hist.map((value) => ({ value, itemStyle: { color: value === null ? C.mute : value >= 0 ? up : down, opacity: 0.6 } })),
      xAxisIndex: macdGrid, yAxisIndex: macdGrid, barWidth: '55%', markLine: referenceLines([0], false),
    });
    addLine('DIF', macd.dif, macdGrid, accent);
    addLine('DEA', macd.dea, macdGrid, gold);
  }
  if (rsiValues) addLine(`RSI(${P.rsi_period})`, rsiValues, rsiGrid, violet, { markLine: referenceLines([30, 70]) });
  if (study) {
    if (prefs.study === 'squeeze') {
      const momentum = studyFields[0].values;
      series.push({
        name: 'Squeeze momentum', type: 'bar', xAxisIndex: studyGrid, yAxisIndex: studyGrid, barWidth: '60%',
        data: momentum.map((value, index) => {
          const previous = momentum[index - 1];
          const strengthening = isNum(previous) && (value >= 0 ? value > previous : value < previous);
          return { value, itemStyle: { color: value === null ? C.mute : value >= 0 ? up : down, opacity: strengthening ? 0.85 : 0.45 } };
        }),
        markLine: referenceLines([0], false),
      }, {
        name: 'Squeeze 状态（非信号）', type: 'scatter', xAxisIndex: studyGrid, yAxisIndex: studyGrid,
        symbolSize: mobile ? 4 : 5, z: 4, encode: { x: 0, y: 1 },
        data: squeezeOn.map((state, index) => ({
          value: [index, state === 0 || state === 1 ? 0 : null],
          itemStyle: { color: state === 1 ? gold : C.mute, opacity: state === 1 ? 1 : 0.75 },
        })),
      });
    } else {
      studyFields.forEach((field, index) => addLine(field.name, field.values, studyGrid, field.color, {
        ...(index === 0 && study.refs ? { markLine: referenceLines(study.refs, prefs.study !== 'cmf') } : {}),
        ...(prefs.study === 'cmf' ? { areaStyle: { color: teal, opacity: 0.12, origin: 0 } } : {}),
      }));
    }
  }
  const defaultStart = ['3Y', '5Y', 'MAX'].includes(range) ? 45 : 0;
  const clampZoom = (value) => Math.max(0, Math.min(100, Number(value)));
  let zoomState = {
    start: isNum(zoom?.start) ? clampZoom(zoom.start) : defaultStart,
    end: isNum(zoom?.end) ? clampZoom(zoom.end) : 100,
  };
  if (zoomState.start > zoomState.end) zoomState = { start: zoomState.end, end: zoomState.start };
  const zoomAxes = grids.map((_, index) => index);
  const chart = create(el, {
    animation: false,
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: tooltip({
      formatter: (params) => {
        const index = tooltipIndex(params);
        const bar = data[index];
        if (!bar) return '';
        const changePct = changeAt(index);
        const tone = changePct === null || changePct === 0 ? C.dim : changePct > 0 ? up : down;
        const rows = [
          tooltipRow('开盘 / 收盘', `${fmtPrice(bar.o)} / ${fmtPrice(bar.c)}`),
          tooltipRow('最高 / 最低', `${fmtPrice(bar.h)} / ${fmtPrice(bar.l)}`),
          tooltipRow('涨跌幅', fmtPct(changePct), tone),
        ];
        if (isNum(bar.v)) rows.push(tooltipRow('成交量', `${fmtCompact(bar.v)} 股`));
        if (channel) {
          const text = metricText(channelFields, index, fmtPrice);
          if (text) rows.push(tooltipRow(`${channel.name} · 价格`, text, channel.color));
          const extras = metricText(channelExtras, index);
          if (extras) rows.push(tooltipRow('通道统计', extras));
        }
        const trend = trendAt(index);
        if (trend && isNum(trend.value)) rows.push(tooltipRow(`${trend.name} · 价格`, `${trend.label} ${fmtPrice(trend.value)}`.trim(), trend.color));
        if (macd) {
          const text = metricText([
            { name: 'DIF', values: macd.dif }, { name: 'DEA', values: macd.dea }, { name: '柱', values: macd.hist },
          ], index);
          if (text) rows.push(tooltipRow('MACD · 价格差', text));
        }
        if (isNum(rsiValues?.[index])) rows.push(tooltipRow(`RSI(${P.rsi_period})`, `${fmtNum(rsiValues[index], 1)} / 100`, violet));
        if (study) {
          let text = metricText(studyFields, index);
          const state = squeezeOn?.[index];
          if (state === 0 || state === 1) text += `${text ? ' · ' : ''}${state === 1 ? '收缩中' : '未收缩'}`;
          if (text) rows.push(tooltipRow(study.name, text));
        }
        return tooltipBox(bar.t, rows);
      },
    }),
    title: titles,
    grid: grids,
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [{
      type: 'inside', xAxisIndex: zoomAxes, filterMode: 'none', ...zoomState,
      zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false,
    }, {
      type: 'slider', xAxisIndex: zoomAxes, filterMode: 'none', ...zoomState,
      left: plotLeft, right: plotRight, bottom: 6, height: 20,
      showDataShadow: false, brushSelect: false, showDetail: !mobile,
      borderColor: C.border, backgroundColor: C.grid, fillerColor: hexToRgba(accent, 0.12),
      handleStyle: { color: accent, borderColor: accent },
      textStyle: { color: C.mute, fontSize: 11, fontFamily: FONT },
      labelFormatter: (value, valueStr) => labelFormatter(valueStr ?? dates[Math.round(value)] ?? ''),
    }],
    series,
  });
  bindLegend(chart);
  if (chart && typeof onZoom === 'function') {
    chart.on('datazoom', (event) => {
      const update = event?.batch?.[0] || event || {};
      const current = chart.getOption().dataZoom?.[0] || {};
      zoomState = {
        start: clampZoom(isNum(update.start) ? update.start : isNum(current.start) ? current.start : zoomState.start),
        end: clampZoom(isNum(update.end) ? update.end : isNum(current.end) ? current.end : zoomState.end),
      };
      onZoom({ ...zoomState });
    });
  }
  return chart;
}

export function exportPNG(el, filename = 'starmap-chart.png', caption = null) {
  const chart = registry.get(el);
  if (!chart) return false;
  const backgroundColor = cssVar('--panel', '#0b1320');
  const image = chart.renderToCanvas({ pixelRatio: 2, backgroundColor });
  let canvas = image;
  if (caption) {
    canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height + 152;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 152);
    ctx.fillStyle = C.text;
    ctx.font = '650 38px Inter, "Noto Sans SC", sans-serif';
    ctx.fillText(caption.title, 28, 60, canvas.width - 220);
    ctx.font = '780 31px Inter, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('Starmap', canvas.width - 26, 60);
    ctx.fillStyle = C.dim;
    ctx.font = '450 24px Inter, "Noto Sans SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(caption.detail, 28, 111, canvas.width - 54);
    ctx.fillStyle = C.border;
    ctx.fillRect(0, 140, canvas.width, 2);
  }
  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}

export function financialsChart(el, rows, mode = 'annual') {
  const list = (rows || [])
    .filter((row) => isNum(row.revenue) || isNum(row.net_profit))
    .slice()
    .reverse();
  if (!list.length) return null;
  const accent = color('--plot-blue');
  const violet = color('--plot-purple');
  const teal = color('--plot-teal');
  const up = color('--chart-up');
  const down = color('--chart-down');
  const gold = color('--plot-gold');
  const dates = list.map((row) => row.date);
  const labelFormatter = (value) => (mode === 'annual' ? String(value).slice(0, 4) : String(value).slice(5));
  return create(el, {
    tooltip: tooltip({
      formatter: (params) => {
        const index = params?.[0]?.dataIndex;
        const row = list[index];
        if (!row) return '';
        return plotTip(`${row.date} · ${mode === 'annual' ? '年报' : '季报'}`, [
          ['营收', isNum(row.revenue) ? fmtCompact(row.revenue) + '美元' : '—'],
          ['净利润', isNum(row.net_profit) ? fmtCompact(row.net_profit) + '美元' : '—', row.net_profit >= 0 ? up : down],
          ['毛利率', fmtPct(row.gross_margin, 1, false)],
          ['净利率', fmtPct(row.net_margin, 1, false)],
          ['营收同比', fmtPct(row.revenue_yoy, 1), row.revenue_yoy >= 0 ? up : down],
        ]);
      },
    }),
    legend: legend({ data: ['营收', '净利润', '毛利率', '净利率'] }),
    grid: { left: 12, right: 18, top: 53, bottom: 6, containLabel: true },
    xAxis: categoryAxis(dates, {
      boundaryGap: true,
      axisLabel: { formatter: labelFormatter },
    }),
    yAxis: [
      valueAxis({ scale: false, name: '十亿美元' }),
      valueAxis({ name: '%', splitLine: { show: false } }),
    ],
    series: [
      {
        name: '营收',
        type: 'bar',
        data: list.map((row) => {
          const value = isNum(row.revenue) ? Number(row.revenue) / 1e9 : null;
          return barPoint(value, isNum(value) && value < 0 ? down : accent);
        }),
        barMaxWidth: 18,
        barGap: '22%',
        barCategoryGap: '38%',
        itemStyle: { color: accent },
      },
      {
        name: '净利润',
        type: 'bar',
        data: list.map((row) => {
          const value = isNum(row.net_profit) ? Number(row.net_profit) / 1e9 : null;
          return barPoint(value, isNum(value) && value < 0 ? down : violet);
        }),
        barMaxWidth: 18,
        itemStyle: { color: violet },
      },
      {
        name: '毛利率',
        type: 'line',
        yAxisIndex: 1,
        data: list.map((row) => num(row.gross_margin)),
        smooth: false,
        symbol: 'circle',
        symbolSize: 3.5,
        lineStyle: { width: 1.35, color: gold },
        itemStyle: { color: gold },
      },
      {
        name: '净利率',
        type: 'line',
        yAxisIndex: 1,
        data: list.map((row) => num(row.net_margin)),
        smooth: false,
        symbol: 'circle',
        symbolSize: 3.5,
        lineStyle: { width: 1.35, color: teal },
        itemStyle: { color: teal },
      },
    ],
  });
}

export function cashflowChart(el, items) {
  const list = (items || []).filter((item) => isNum(item.ocf) || isNum(item.fcf)).slice();
  if (!list.length) return null;
  const accent = color('--plot-blue');
  const teal = color('--plot-teal');
  const down = color('--chart-down');
  const dates = list.map((item) => item.date);
  return create(el, {
    tooltip: tooltip({
      formatter: (params) => {
        const index = params?.[0]?.dataIndex;
        const row = list[index];
        if (!row) return '';
        const money = (v) => isNum(v) ? fmtCompact(v) + '美元' : '—';
        return plotTip(`${row.date} · SEC 10-K`, [
          ['经营现金流', money(row.ocf), teal],
          ['资本开支', money(row.capex), down],
          ['自由现金流', money(row.fcf), accent],
        ]);
      },
    }),
    legend: legend({ data: ['经营现金流', '资本开支', '自由现金流'] }),
    grid: { left: 12, right: 18, top: 53, bottom: 6, containLabel: true },
    xAxis: categoryAxis(dates, {
      boundaryGap: true,
      axisLabel: { formatter: (value) => String(value).slice(0, 4) },
    }),
    yAxis: valueAxis({
      scale: false, name: '十亿美元',
    }),
    series: [
      {
        name: '经营现金流',
        type: 'bar',
        data: list.map((item) => {
          const value = isNum(item.ocf) ? Number(item.ocf) / 1e9 : null;
          return barPoint(value, isNum(value) && value < 0 ? down : teal);
        }),
        barMaxWidth: 18,
        barGap: '26%',
        barCategoryGap: '38%',
        itemStyle: { color: teal },
      },
      {
        name: '资本开支',
        type: 'bar',
        data: list.map((item) => {
          const value = isNum(item.capex) ? -Math.abs(Number(item.capex)) / 1e9 : null;
          return barPoint(value, down);
        }),
        barMaxWidth: 18,
        itemStyle: { color: down },
      },
      {
        name: '自由现金流',
        type: 'line',
        data: list.map((item) => (isNum(item.fcf) ? Number(item.fcf) / 1e9 : null)),
        smooth: false,
        symbol: 'circle',
        symbolSize: 3.5,
        lineStyle: { width: 1.5, color: accent },
        itemStyle: { color: accent },
      },
    ],
  });
}

export function earningsQualityChart(el, rows, ratios, mode = 'annual') {
  const ratioMap = new Map((ratios || []).map((item) => [item.date, item]));
  const list = (rows || []).filter((row) => isNum(row.net_income) || isNum(row.ocf)).slice();
  if (!list.length) return null;
  const violet = color('--plot-purple');
  const teal = color('--plot-teal');
  const down = color('--chart-down');
  const gold = color('--plot-gold');
  const dates = list.map((row) => row.date);
  const label = (value) => (mode === 'annual' ? String(value).slice(0, 4) : String(value).slice(2, 7));
  const ratio = (date, key) => ratioMap.get(date)?.[key] ?? null;
  return create(el, {
    tooltip: tooltip({
      formatter: (params) => {
        const index = params?.[0]?.dataIndex;
        const row = list[index];
        if (!row) return '';
        const r = ratioMap.get(row.date) || {};
        return plotTip(`${row.date} · SEC XBRL`, [
          ['净利润', isNum(row.net_income) ? fmtCompact(row.net_income) + '美元' : '—', violet],
          ['经营现金流', isNum(row.ocf) ? fmtCompact(row.ocf) + '美元' : '—', teal],
          ['现金转化 OCF/NI', isNum(r.ocf_to_ni) ? fmtNum(r.ocf_to_ni) + 'x' : '—', teal],
          ['应计比率', fmtPct(r.accrual_ratio, 1, false), gold],
          ['ROE', fmtPct(r.roe, 1, false)],
        ]);
      },
    }),
    legend: legend({ data: ['净利润', '现金转化', '应计比率'] }),
    grid: { left: 12, right: 18, top: 53, bottom: 6, containLabel: true },
    xAxis: categoryAxis(dates, {
      boundaryGap: true,
      axisLabel: { formatter: label },
    }),
    yAxis: [
      valueAxis({ scale: false, name: '十亿美元' }),
      valueAxis({ name: '%', splitLine: { show: false } }),
    ],
    series: [
      {
        name: '净利润',
        type: 'bar',
        data: list.map((row) => {
          const value = isNum(row.net_income) ? Number(row.net_income) / 1e9 : null;
          return barPoint(value, isNum(value) && value < 0 ? down : violet);
        }),
        barMaxWidth: 18,
        barCategoryGap: '42%',
        itemStyle: { color: violet },
      },
      {
        name: '现金转化',
        type: 'line',
        yAxisIndex: 1,
        data: list.map((row) => {
          const value = ratio(row.date, 'ocf_to_ni');
          return isNum(value) ? Number(value) * 100 : null;
        }),
        smooth: false,
        symbol: 'circle',
        symbolSize: 3.5,
        lineStyle: { width: 1.4, color: teal },
        itemStyle: { color: teal },
      },
      {
        name: '应计比率',
        type: 'line',
        yAxisIndex: 1,
        data: list.map((row) => {
          const value = ratio(row.date, 'accrual_ratio');
          return isNum(value) ? Number(value) : null;
        }),
        smooth: false,
        symbol: 'circle',
        symbolSize: 3.5,
        lineStyle: { width: 1.4, color: gold, type: 'dashed' },
        itemStyle: { color: gold },
      },
    ],
  });
}

export function performanceChart(el, { dates = [], series = {}, benchmarkName = '基准', labels = {} }) {
  const keys = Object.keys(series || {}).filter((key) => Array.isArray(series[key]) && series[key].length);
  if (!dates.length || !keys.length) return null;
  const colors = palette();
  const ticks = sparseDates(dates, Math.min(8, Math.max(3, Math.floor(el.clientWidth / 80))));
  const solo = keys.filter((key) => key !== 'benchmark').length === 1;
  return create(el, {
    tooltip: seriesTooltip((v) => fmtNum(v)),
    legend: legend({ data: keys.map((key) => labels[key] || key) }),
    grid: { left: 6, right: 32, top: 42, bottom: 5, containLabel: true },
    xAxis: categoryAxis(dates, {
      axisLabel: ticks,
    }),
    yAxis: valueAxis(),
    series: keys.map((key, index) => {
      const isBenchmark = key === 'benchmark';
      const hex = isBenchmark ? C.mute : colors[index % colors.length];
      return {
        name: labels[key] || key,
        type: 'line',
        data: series[key],
        smooth: false,
        symbol: 'none',
        connectNulls: false,
        sampling: series[key].length > 600 ? 'lttb' : undefined,
        lineStyle: {
          width: isBenchmark ? 1.6 : 2,
          color: isBenchmark ? C.mute : hex,
          type: isBenchmark ? 'dashed' : 'solid',
        },
        itemStyle: { color: isBenchmark ? C.mute : hex },
        areaStyle: solo && !isBenchmark ? { color: areaGradient(hex, 0.12) } : undefined,
        emphasis: { focus: 'series' },
      };
    }),
  });
}

export function drawdownChart(el, { dates = [], series = {}, labels = {} }) {
  const keys = Object.keys(series || {}).filter((key) => Array.isArray(series[key]) && series[key].length);
  if (!dates.length || !keys.length) return null;
  const colors = palette();
  const ticks = sparseDates(dates, Math.min(8, Math.max(3, Math.floor(el.clientWidth / 80))));
  return create(el, {
    tooltip: seriesTooltip((v) => fmtPct(v, 2, false), ' · 回撤'),
    legend: legend({ data: keys.map((key) => labels[key] || key) }),
    grid: { left: 6, right: 32, top: 42, bottom: 5, containLabel: true },
    xAxis: categoryAxis(dates, {
      axisLabel: ticks,
    }),
    yAxis: valueAxis({
      max: 0,
      min: (value) => Math.min(-1, Math.floor((value.min || 0) * 1.15)),
      axisLabel: { formatter: (value) => tickLabel(value, '%') },
    }),
    series: keys.map((key, index) => {
      const isBenchmark = key === 'benchmark';
      const hex = isBenchmark ? C.mute : colors[index % colors.length];
      return {
        name: labels[key] || key,
        type: 'line',
        data: series[key],
        smooth: false,
        symbol: 'none',
        connectNulls: false,
        sampling: series[key].length > 600 ? 'lttb' : undefined,
        lineStyle: { width: isBenchmark ? 1.2 : 1.5, color: hex, type: isBenchmark ? 'dashed' : 'solid' },
        itemStyle: { color: hex },
        areaStyle: isBenchmark ? undefined : { color: areaGradient(hex, 0.10) },
        emphasis: { focus: 'series' },
      };
    }),
  });
}

export function rollingRiskChart(
  el,
  {
    dates = [],
    portfolioVol = [],
    benchmarkVol = [],
    beta = [],
    mode = 'vol',
    labels = {},
  } = {},
) {
  if (!dates.length) return null;
  const accent = color('--plot-blue');
  const violet = color('--plot-purple');
  const mute = C.mute;
  const ticks = sparseDates(dates, Math.min(8, Math.max(3, Math.floor(el.clientWidth / 80))));
  const betaMode = mode === 'beta' && beta.some(isNum);
  if (!betaMode && !portfolioVol.some(isNum)) return null;

  const series = betaMode
    ? [
        {
          name: labels.beta || '组合 Beta',
          type: 'line',
          data: beta,
          smooth: false,
          symbol: 'none',
          connectNulls: false,
          lineStyle: { width: 1.7, color: violet },
          itemStyle: { color: violet },
          areaStyle: { color: areaGradient(violet, 0.09) },
          markLine: {
            silent: true,
            symbol: 'none',
            label: {
              show: true,
              position: 'insideEndTop',
              formatter: '1.0',
              color: mute,
              fontSize: 11,
              fontFamily: FONT,
            },
            lineStyle: { color: mute, type: 'dashed', opacity: 0.5 },
            data: [{ yAxis: 1 }],
          },
        },
      ]
    : [
        {
          name: labels.portfolio || '组合',
          type: 'line',
          data: portfolioVol,
          smooth: false,
          symbol: 'none',
          connectNulls: false,
          lineStyle: { width: 1.8, color: accent },
          itemStyle: { color: accent },
          areaStyle: { color: areaGradient(accent, 0.12) },
        },
        {
          name: labels.benchmark || '基准',
          type: 'line',
          data: benchmarkVol,
          smooth: false,
          symbol: 'none',
          connectNulls: false,
          lineStyle: { width: 1.2, color: mute, type: 'dashed' },
          itemStyle: { color: mute },
        },
      ];

  const keys = series
    .filter((item) => item.data.some(isNum))
    .map((item) => item.name);
  return create(el, {
    tooltip: seriesTooltip(betaMode ? (v) => fmtNum(v) : (v) => fmtPct(v, 1, false), betaMode ? ' · 滚动 Beta' : ' · 滚动波动率'),
    legend: betaMode ? legend({ show: false }) : legend({ data: keys }),
    grid: { left: 6, right: 32, top: betaMode ? 14 : 42, bottom: 5, containLabel: true },
    xAxis: categoryAxis(dates, {
      axisLabel: ticks,
    }),
    yAxis: valueAxis({
      scale: true,
      axisLabel: {
        formatter: (value) => tickLabel(value, betaMode ? '' : '%'),
      },
    }),
    series,
  });
}

export function riskReturnScatter(el, metrics, { labels = {} } = {}) {
  const points = (metrics || []).filter(
    (item) => isNum(item.volatility) && isNum(item.annual_return) && item.symbol,
  );
  if (!points.length) return null;
  const colors = palette();
  return create(el, {
    tooltip: {
      ...tooltip({ trigger: 'item' }),
      formatter: (params) => {
        const item = params.data || {};
        return plotTip(`${item.name} · ${labels[item.name] || ''}`, [
          ['年化收益', fmtPct(item.annual)],
          ['年化波动', fmtPct(item.vol, 2, false)],
          ['区间收益', fmtPct(item.total)],
          ['夏普比率', fmtNum(item.sharpe)],
          ['最大回撤', fmtPct(item.drawdown)],
        ]);
      },
    },
    grid: { left: 14, right: 24, top: 38, bottom: 36, containLabel: true },
    xAxis: valueAxis({
      name: '年化波动率 %',
      nameLocation: 'middle',
      nameGap: 27,
      axisLabel: { formatter: (value) => tickLabel(value, '%') },
    }),
    yAxis: valueAxis({
      name: '年化收益 %',
      nameTextStyle: { padding: [0, 0, 6, 0] },
      axisLabel: { formatter: (value) => tickLabel(value, '%') },
    }),
    series: [
      {
        type: 'scatter',
        symbolSize: 13,
        data: points.map((item, index) => ({
          name: item.symbol,
          value: [Number(item.volatility), Number(item.annual_return)],
          vol: Number(item.volatility),
          annual: Number(item.annual_return),
          total: item.total_return,
          sharpe: item.sharpe,
          drawdown: item.max_drawdown,
          itemStyle: { color: colors[index % colors.length] },
        })),
        label: {
          show: true,
          position: 'top',
          distance: 5,
          color: C.dim,
          fontSize: 12,
          fontFamily: FONT,
          formatter: (params) => params.data.name,
        },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { color: C.mute, fontSize: 12, formatter: '零收益', position: 'insideEndTop' },
          lineStyle: { color: C.border, type: 'dashed' },
          data: [{ yAxis: 0 }],
        },
        emphasis: { scale: 1.2 },
      },
    ],
  });
}

export function correlationHeatmap(el, { symbols = [], matrix = [] }) {
  if (!symbols.length || !matrix.length) return null;
  const data = [];
  matrix.forEach((row, y) => {
    row.forEach((value, x) => {
      if (isNum(value)) data.push([x, y, Number(value)]);
    });
  });
  const compact = el.clientWidth < 560;
  const rotate = compact && symbols.length > 5 ? 38 : 0;
  const labelSize = compact || symbols.length > 8 ? 11 : 12;
  return create(el, {
    tooltip: {
      trigger: 'item',
      backgroundColor: color('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
      borderColor: color('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
      borderWidth: 1,
      padding: [8, 11],
      textStyle: { color: C.text, fontSize: 12.5, fontFamily: FONT },
      extraCssText: `border-radius: 9px; box-shadow: ${color('--chart-tooltip-shadow', '0 16px 40px rgba(0,0,0,.45)')};`,
      formatter: (params) => {
        const [x, y, value] = params.value;
        return `<div style="font-family:${FONT};font-size:12px">${esc(symbols[y])} × ${esc(symbols[x])}<br/><span style="color:${C.mute}">相关系数</span> <b>${Number(value).toFixed(3)}</b></div>`;
      },
    },
    grid: { left: 8, right: 8, top: 8, bottom: rotate ? 24 : 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: symbols,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: C.dim,
        fontSize: labelSize,
        fontFamily: FONT,
        interval: symbols.length > 10 ? 'auto' : 0,
        rotate,
        margin: rotate ? 8 : 4,
      },
      splitArea: { show: false },
    },
    yAxis: {
      type: 'category',
      data: symbols,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: C.dim, fontSize: labelSize, fontFamily: FONT },
      splitArea: { show: false },
    },
    visualMap: {
      min: -1,
      max: 1,
      show: false,
      inRange: {
        color: [
          color('--chart-heat-low', '#f65c6c'),
          color('--chart-heat-mid', '#24324a'),
          color('--chart-heat-high', '#5ad1ff'),
        ],
      },
    },
    series: [
      {
        type: 'heatmap',
        data,
        label: {
          show: true,
          color: color('--chart-heat-text', '#e9eefb'),
          fontSize: 12,
          fontFamily: FONT,
          formatter: (params) => Number(params.value[2]).toFixed(2),
        },
        itemStyle: { borderColor: color('--chart-gap', '#070d17'), borderWidth: 2, borderRadius: 3 },
        emphasis: { itemStyle: { borderColor: color('--plot-blue') } },
      },
    ],
  });
}

export function donut(el, items, { paletteOverride = null } = {}) {
  const list = (items || []).filter((item) => isNum(item.value) && Number(item.value) > 0);
  if (!list.length) return null;
  const colors = paletteOverride || palette();
  return create(el, {
    color: colors,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: color('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
      borderColor: color('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
      borderWidth: 1,
      padding: [8, 11],
      textStyle: { color: C.text, fontSize: 12.5, fontFamily: FONT },
      extraCssText: `border-radius: 9px; box-shadow: ${color('--chart-tooltip-shadow', '0 16px 40px rgba(0,0,0,.45)')};`,
      formatter: (params) => {
        return `<div style="font-family:${FONT};font-size:12px;min-width:130px"><div style="color:${C.text};margin-bottom:3px">${esc(params.name)}</div><div style="display:flex;justify-content:space-between;gap:16px"><span style="color:${C.mute}">市值</span><span>${fmtCompact(params.value)}美元</span></div><div style="display:flex;justify-content:space-between;gap:16px"><span style="color:${C.mute}">占比</span><span>${Number(params.percent).toFixed(1)}%</span></div></div>`;
      },
    },
    series: [
      {
        type: 'pie',
        radius: ['65%', '88%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: true,
        padAngle: 1.5,
        itemStyle: { borderColor: color('--chart-panel', '#0b1320'), borderWidth: 2, borderRadius: 3 },
        label: { show: false },
        labelLine: { show: false },
        emphasis: {
          scale: false,
          itemStyle: { shadowBlur: 0 },
        },
        data: list.map((item) => ({ name: item.name, value: Number(item.value) })),
      },
    ],
  });
}

export function breadthGauge(el, ratio) {
  const value = isNum(ratio) ? Number(ratio) : 0;
  const up = value >= 50 ? color('--chart-up') : color('--chart-down');
  return create(el, {
    animationDuration: 160,
    series: [
      {
        type: 'gauge',
        startAngle: 205,
        endAngle: -25,
        min: 0,
        max: 100,
        center: ['50%', '72%'],
        radius: '105%',
        progress: { show: true, width: 11, roundCap: true, itemStyle: { color: up } },
        axisLine: { lineStyle: { width: 11, color: [[1, C.border]] } },
        pointer: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        anchor: { show: false },
        title: { show: false },
        detail: {
          valueAnimation: true,
          formatter: (current) => fmtPct(current, 1, false),
          offsetCenter: [0, '-18%'],
          color: C.text,
          fontSize: 26,
          fontFamily: FONT,
          fontWeight: 500,
        },
        data: [{ value }],
      },
    ],
  });
}

function macroCreate(el, option) {
  return create(el, { animationDuration: 160, animationDurationUpdate: 150, ...option });
}

function macroReferenceLine(references, unit = '') {
  const list = (references || [])
    .map((reference) => (isNum(reference) ? { value: Number(reference) } : reference))
    .filter((reference) => reference && isNum(reference.value));
  if (!list.length) return undefined;
  return {
    silent: true,
    symbol: 'none',
    label: {
      show: true,
      color: C.mute,
      fontSize: 12,
      fontFamily: FONT,
      position: 'insideStartTop',
      formatter: (params) => params.data.referenceLabel,
      opacity: 1, backgroundColor: C.panel, padding: [2, 4], borderRadius: 3,
    },
    lineStyle: { color: C.mute, opacity: 0.68, type: 'dashed', width: 1 },
    data: list.map((reference) => ({
      yAxis: Number(reference.value),
      referenceLabel: reference.label || `参考 ${fmtNum(reference.value, 2)}${unit}`,
      ...(reference.color ? { lineStyle: { color: reference.color, type: 'dashed' } } : {}),
    })),
  };
}

function macroPointList(points) {
  return (Array.isArray(points) ? points : []).filter((point) => point && point.d);
}

function macroTimeLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}


// One visual grammar for sampled data. Category charts retain explicit holes,
// while series published on different dates keep their own time coordinates.
function pointValue(value) {
  if (Array.isArray(value)) return value[1];
  return value && typeof value === 'object' ? value.value : value;
}

function timeline(el, dates, definitions, {
  unit = '', digits = 2, references = [], labelFormatter, valueFormatter,
  yMin, yMax, note = '', legendVisible = true, tooltipFormatter, sharedCalendar = false,
} = {}) {
  const list = definitions.filter((row) => row.data?.some((v) => isNum(pointValue(v))));
  if (!el || !list.length) return null;
  const colors = palette();
  const bars = list.some((row) => row.type === 'bar');
  const positive = bars && color('--chart-up');
  const negative = bars && color('--chart-down');
  const series = list.map((row, index) => {
    const hex = row.color || colors[index % colors.length];
    const common = {
      name: row.name, data: row.data, type: row.type || 'line', itemStyle: { color: hex },
      markLine: index === 0 ? macroReferenceLine(references, unit) : undefined,
    };
    if (row.type === 'bar') {
      return {
        ...common, barMaxWidth: 22,
        data: row.data.map((v) => barPoint(v, row.signed ? (v < 0 ? negative : positive) : hex)),
      };
    }
    const tail = row.data.at(-1);
    return {
      ...common, showSymbol: false, connectNulls: false, step: row.step ? 'end' : false,
      lineStyle: { color: hex, type: row.dashed ? 'dashed' : 'solid', width: row.dashed ? 1.6 : 2 },
      emphasis: { focus: 'series' },
      areaStyle: row.area ? { color: areaGradient(hex, .17) } : undefined,
      markPoint: isNum(pointValue(tail)) && !row.dashed && list.length <= 3 ? {
        silent: true, symbol: 'circle', symbolSize: 6, label: { show: false },
        itemStyle: { color: hex, borderColor: C.panel, borderWidth: 1 },
        data: [{ coord: dates ? [dates.length - 1, tail] : tail }],
      } : undefined,
    };
  });
  const format = (v) => isNum(v) ? fmtNum(v, digits) + unit : '—';
  const axis = dates
    ? categoryAxis(dates, { boundaryGap: bars || sharedCalendar, axisLabel: { formatter: labelFormatter || dateLabel(dates) } })
    : { type: 'time', axisLine: { lineStyle: { color: C.border } }, axisTick: { show: false },
        axisLabel: { formatter: macroTimeLabel }, splitLine: { show: false } };
  const byName = new Map(list.map((row) => [row.name, row]));
  return create(el, {
    animation: false, color: colors, series,
    legend: legendVisible ? legend({
      data: list.map((row) => row.name),
      formatter: (name) => {
        const row = byName.get(name);
        const label = el.clientWidth < 450 && row?.shortName ? row.shortName : name;
        const fits = row && (list.length === 1 || (list.length === 2 && el.clientWidth >= 380));
        return fits ? label + '  ' + format(pointValue(row.data.at(-1))) : label;
      },
    }) : undefined,
    grid: sharedCalendar
      ? { left: 65, right: 23, top: legendVisible ? 42 : 12, bottom: 31 }
      : { left: 6, right: 32, top: legendVisible ? 42 : 12, bottom: 5, containLabel: true },
    xAxis: axis,
    yAxis: valueAxis({
      scale: !bars, min: yMin, max: yMax, splitNumber: el.clientHeight < 190 ? 3 : 5,
      axisLabel: { formatter: valueFormatter || ((v) => tickLabel(v, unit)) },
    }),
    tooltip: tooltip({
      axisPointer: { type: bars ? 'shadow' : 'line' },
      formatter: tooltipFormatter || ((items) => {
        const first = items[0];
        if (!first) return '';
        const date = dates ? dates[first.dataIndex] : first.value?.[0];
        const rows = items.map((item) => {
          const count = list[item.seriesIndex]?.sample_counts?.[item.dataIndex];
          return `<div>${item.marker}${esc(item.seriesName)}${isNum(count) ? ' · ' + fmtNum(count, 0) + ' 只' : ''}
            <b>${esc(format(pointValue(item.value)))}</b></div>`;
        }).join('');
        return `<div class="plot-tip"><time>${esc(date)}${note ? ' · ' + esc(note) : ''}</time>${rows}</div>`;
      }),
    }),
  });
}

function dateLabel(dates) {
  const span = Date.parse(dates.at(-1)) - Date.parse(dates[0]);
  return (v) => span > 366 * 86400000 ? String(v).slice(0, 7) : String(v).slice(5);
}

export function observationLines(el, raw, {
  unit = '%', digits = 1, name = '', areaIndex = -1, marks = [], ...options
} = {}) {
  if (!raw?.dates?.length) return null;
  const definitions = (raw.series || []).map((row, i) => ({
    ...row, data: row.values, area: row.area || i === areaIndex,
  }));
  return timeline(el, raw.dates, definitions, { unit, digits, note: name, references: marks, ...options });
}

export function changeBars(el, points, { name, unit = ' bp', digits = 0, tooltipFormatter, sharedCalendar } = {}) {
  return timeline(el, points.map((p) => p.d), [
    { name, type: 'bar', signed: true, data: points.map((p) => p.v) },
  ], { unit, digits, legendVisible: false, tooltipFormatter, sharedCalendar });
}

export function macroLine(el, points, { color, name, area = true, step, threshold, references, ...options } = {}) {
  const rows = macroPointList(points);
  const levels = references?.length ? references : isNum(threshold) ? [{ value: threshold }] : [];
  return timeline(el, rows.map((p) => p.d), [
    { name: name || '数值', color, step, area, data: rows.map((p) => isNum(p.v) ? Number(p.v) : null) },
  ], { references: levels, ...options });
}

export function macroMultiLine(el, groups, options = {}) {
  const lines = (groups || []).map((row) => ({
    ...row, data: macroPointList(row.points).map((p) => [p.d, isNum(p.v) ? Number(p.v) : null]),
  }));
  return timeline(el, null, lines, { unit: '%', ...options });
}

export function macroBarLine(el, bars, lines = [], options = {}) {
  const groups = [{ name: '数值', ...bars, type: 'bar' }, ...lines];
  const dates = [...new Set(groups.flatMap((row) => macroPointList(row.points).map((p) => p.d)))].sort();
  const definitions = groups.map((row) => {
    const values = new Map(macroPointList(row.points).map((p) => [p.d, p.v]));
    return { ...row, data: dates.map((d) => isNum(values.get(d)) ? Number(values.get(d)) : null) };
  });
  return timeline(el, dates, definitions, options);
}

export function macroBar(el, points, options = {}) {
  return macroBarLine(el, { name: options.name || '数值', points, color: options.color }, [], options);
}

export function macroSmallMultiples(el, panes) {
  const list = (panes || []).filter((pane) => Array.isArray(pane.points));
  if (!list.length || !list.some((pane) => pane.points.some((point) => isNum(point?.v)))) return null;
  const colors = palette();
  const height = el.clientHeight || 270;
  const top = 28;
  const bottom = 32;
  const gap = 45;
  const paneHeight = Math.max(44, (height - top - bottom - gap * (list.length - 1)) / list.length);
  const allDates = list.flatMap((pane) => macroPointList(pane.points).map((point) => point.d)).sort();
  const domain = allDates.length ? { min: allDates[0], max: allDates[allDates.length - 1] } : {};
  const grids = [];
  const titles = [];
  const xAxis = [];
  const yAxis = [];
  const series = [];
  const tooltipMeta = new Map();
  list.forEach((pane, index) => {
    const gridTop = top + index * (paneHeight + gap);
    const tint = pane.color || colors[index % colors.length];
    const unit = pane.unit || '';
    const digits = pane.digits ?? 2;
    grids.push({ left: 62, right: 32, top: gridTop, height: paneHeight, containLabel: false });
    titles.push({
      text: `${pane.name}${pane.points.some((point) => isNum(point?.v)) ? '' : ' · 暂无观测'}`,
      left: 8,
      top: gridTop - 19,
      padding: 0,
      textStyle: { color: C.dim, fontSize: 12, fontFamily: FONT, fontWeight: 500 },
    });
    xAxis.push({
      type: 'time',
      gridIndex: index,
      ...domain,
      axisLine: { lineStyle: { color: C.border } },
      axisTick: { show: false },
      axisLabel: index === list.length - 1
        ? { formatter: macroTimeLabel }
        : { show: false },
      splitLine: { show: false },
    });
    yAxis.push(valueAxis({
      gridIndex: index,
      scale: true,
      splitNumber: 3,
      axisLabel: {
        formatter: pane.valueFormatter || ((value) => tickLabel(value, unit)),
      },
    }));
    series.push({
      name: pane.name,
      type: 'line',
      xAxisIndex: index,
      yAxisIndex: index,
      data: macroPointList(pane.points).map((point) => [point.d, isNum(point.v) ? Number(point.v) : null]),
      smooth: false,
      step: pane.step ? 'end' : false,
      connectNulls: false,
      symbol: 'none',
      lineStyle: { width: 1.55, color: tint, type: pane.dashed ? 'dashed' : 'solid' },
      itemStyle: { color: tint },
      markLine: macroReferenceLine(pane.references || [], unit),
    });
    tooltipMeta.set(pane.name, { unit, digits });
  });
  return macroCreate(el, {
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: tooltip({
      formatter: (params) => {
        const firstValue = params?.[0]?.value;
        const date = Array.isArray(firstValue) ? firstValue[0] : params?.[0]?.axisValueLabel || '';
        const rows = params.map((item) => {
          const raw = pointValue(item.value);
          const meta = tooltipMeta.get(item.seriesName);
          return [item.seriesName, isNum(raw) ? fmtNum(raw, meta.digits) + meta.unit : '—', item.color];
        });
        return plotTip(date, rows);
      },
    }),
    title: titles,
    grid: grids,
    xAxis,
    yAxis,
    series,
  });
}

export function yieldCurve(el, current, previous) {
  const currentList = Array.isArray(current) ? current : [];
  const previousList = Array.isArray(previous) ? previous : [];
  const terms = (currentList.length ? currentList : previousList).map((item) => item.term);
  const currentMap = new Map(currentList.map((item) => [item.term, item]));
  const previousMap = new Map(previousList.map((item) => [item.term, item]));
  const hasCurrent = currentList.some((item) => isNum(item.value));
  const hasPrevious = previousList.some((item) => isNum(item.value));
  if (!terms.length || (!hasCurrent && !hasPrevious)) return null;
  const accent = color('--plot-blue');
  const muted = color('--text-mute', '#61718c');
  const groups = [
    { name: '当前曲线', points: currentMap, color: accent, dashed: false, show: hasCurrent },
    { name: '一年前', points: previousMap, color: muted, dashed: true, show: hasPrevious },
  ].filter((group) => group.show);
  return macroCreate(el, {
    tooltip: tooltip({
      formatter: (params) => {
        const rows = params.map((item) => {
          const raw = item.data?.value;
          const value = isNum(raw) ? `${fmtNum(raw)}% · ${item.data?.asOf || '—'}` : '—';
          return [item.seriesName, value, item.color];
        });
        return plotTip(`${params[0]?.axisValue || ''} 期限`, rows);
      },
    }),
    legend: legend({ data: groups.map((group) => group.name) }),
    grid: { left: 6, right: 22, top: 42, bottom: 5, containLabel: true },
    xAxis: categoryAxis(terms, { boundaryGap: false }),
    yAxis: valueAxis({
      scale: true,
      axisLabel: { formatter: (value) => tickLabel(value, '%') },
    }),
    series: groups.map((group) => ({
      name: group.name,
      type: 'line',
      data: terms.map((term) => {
        const point = group.points.get(term);
        return { value: isNum(point?.value) ? Number(point.value) : null, asOf: point?.as_of || null };
      }),
      smooth: false,
      connectNulls: false,
      symbol: 'circle',
      symbolSize: group.dashed ? 4 : 5,
      lineStyle: { width: group.dashed ? 1.2 : 2, color: group.color, type: group.dashed ? 'dashed' : 'solid' },
      itemStyle: { color: group.color },
    })),
  });
}

export function barListChart(el, items, { tone = 'performance' } = {}) {
  const list = (items || []).filter((item) => isNum(item.value));
  if (!list.length) return null;
  const accent = color('--plot-blue');
  return create(el, {
    tooltip: tooltip({
      formatter: (params) => `${esc(params[0].name)}　<b>${fmtPct(params[0].value)}</b>`,
    }),
    grid: { left: 8, right: 16, top: 8, bottom: 2, containLabel: true },
    xAxis: valueAxis({ scale: false, axisLabel: { show: false }, splitLine: { show: false } }),
    yAxis: categoryAxis(list.map((item) => item.name), {
      inverse: true,
      boundaryGap: true,
      axisLabel: { color: C.dim, fontSize: 12, fontFamily: FONT },
      axisLine: { show: false },
    }),
    series: [
      {
        type: 'bar',
        data: list.map((item) => {
          const value = Number(item.value);
          const hex = tone === 'allocation' ? accent : value >= 0 ? color('--up') : color('--down');
          return barPoint(value, hex, true);
        }),
        barWidth: 9,
        markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: accent, opacity: 0.25 }, data: [{ xAxis: 0 }] },
      },
    ],
  });
}

export function macroQuadrant(el, { trail = [], current = null, thresholds = {} } = {}) {
  const points = (trail || []).filter((item) => isNum(item.x) && isNum(item.y));
  if (!points.length && !current) return null;
  const all = current ? [...points, current] : points;
  const growth = Number(thresholds.growth ?? 0);
  const inflation = Number(thresholds.inflation ?? 2);
  const xs = all.map((item) => Number(item.x));
  const ys = all.map((item) => Number(item.y));
  const xPad = Math.max(0.35, (Math.max(...xs) - Math.min(...xs)) * 0.18);
  const yPad = Math.max(0.4, (Math.max(...ys) - Math.min(...ys)) * 0.18);
  // Round outwards to complete intervals, including unusually large shocks.
  const xStep = Math.max(...xs) - Math.min(...xs) > 2 ? 1 : 0.2;
  const yStep = Math.max(...ys) - Math.min(...ys) > 4 ? 1 : 0.5;
  const minX = Math.floor((Math.min(growth, ...xs) - xPad) / xStep) * xStep;
  const maxX = Math.ceil((Math.max(growth, ...xs) + xPad) / xStep) * xStep;
  const minY = Math.floor((Math.min(inflation, ...ys) - yPad) / yStep) * yStep;
  const maxY = Math.ceil((Math.max(inflation, ...ys) + yPad) / yStep) * yStep;
  const accent = color('--plot-blue');
  const up = color('--chart-up');
  const down = color('--chart-down');
  const gold = color('--plot-gold');
  const violet = color('--plot-purple');
  const quadrantStyle = (hex) => ({ color: hexToRgba(hex, 0.065) });
  const areaLabel = { show: true, position: 'insideTopLeft', fontSize: 12, fontWeight: 550, fontFamily: FONT, color: C.dim, distance: 6 };
  return create(el, {
    animation: false,
    tooltip: tooltip({
      trigger: 'item',
      formatter: ({ value }) => {
        if (!Array.isArray(value)) return '';
        return `<div class="plot-tip"><time>${esc(value[2])}</time><div>增长动能<b>${fmtNum(value[0])}</b></div>
          <div>核心通胀<b>${fmtNum(value[1])}%</b></div></div>`;
      },
    }),
    grid: { left: 44, right: 18, top: 18, bottom: 34, containLabel: true },
    xAxis: valueAxis({
      name: '增长动能 · CFNAI 3M',
      nameLocation: 'middle',
      nameGap: 28,
      min: minX,
      max: maxX,
      interval: xStep,
    }),
    yAxis: valueAxis({
      name: '核心通胀 · %',
      nameLocation: 'middle',
      nameGap: 42,
      min: minY,
      max: maxY,
      interval: yStep,
    }),
    series: [
      {
        type: 'line',
        data: points.map((item) => [Number(item.x), Number(item.y), item.date]),
        symbol: 'circle',
        symbolSize: 4,
        lineStyle: { width: 1.6, color: accent, opacity: 0.7 },
        itemStyle: { color: accent, opacity: 0.9 },
        emphasis: { scale: 2 },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { show: false },
          lineStyle: { color: C.mute, type: 'dashed', opacity: 0.38 },
          data: [{ xAxis: growth }, { yAxis: inflation }],
        },
        markArea: {
          silent: true,
          data: [
            [{ name: '滞胀', coord: [minX, inflation], itemStyle: quadrantStyle(down), label: areaLabel }, { coord: [growth, maxY] }],
            [{ name: '再通胀', coord: [growth, inflation], itemStyle: quadrantStyle(gold), label: areaLabel }, { coord: [maxX, maxY] }],
            [{ name: '放缓', coord: [minX, minY], itemStyle: quadrantStyle(violet), label: areaLabel }, { coord: [growth, inflation] }],
            [{ name: '复苏', coord: [growth, minY], itemStyle: quadrantStyle(up), label: areaLabel }, { coord: [maxX, inflation] }],
          ],
        },
      },
      current
        ? {
            type: 'scatter',
            data: [{ value: [Number(current.x), Number(current.y), current.date] }],
            symbolSize: 13,
            itemStyle: { color: accent, opacity: 1, borderColor: color('--panel'), borderWidth: 2.5,
              shadowBlur: 9, shadowColor: hexToRgba(accent, .35) },
            z: 5,
          }
        : { type: 'scatter', data: [] },
    ],
  });
}

const chinaIndexColors = () => ({ sh: color('--plot-blue'), cyb: color('--plot-teal'), kc50: color('--plot-purple') });

function yearsBefore(date, years) {
  return `${Number(String(date).slice(0, 4)) - years}${String(date).slice(4)}`;
}

export function chinaTransmission(el, payload, { range = 'all' } = {}) {
  const indexColors = chinaIndexColors();
  const rateColor = color('--plot-gold');
  const indexes = (payload?.indexes || []).filter((item) => item?.points?.length);
  if (!el || !indexes.length) return null;
  const anchor = indexes.find((item) => item.id === 'sh') || indexes[0];
  const lastDay = anchor.points[anchor.points.length - 1].d;
  const cutoff = range === '5y' ? yearsBefore(lastDay, 5) : range === '10y' ? yearsBefore(lastDay, 10) : '0000-00-00';
  const dates = anchor.points.filter((point) => point.d >= cutoff).map((point) => point.d);
  if (!dates.length) return null;
  const maps = Object.fromEntries(
    indexes.map((item) => [item.id, new Map(item.points.map((point) => [point.d, point.c]))]),
  );
  const steps = payload?.policy?.steps || [];
  let stepIndex = 0;
  while (stepIndex + 1 < steps.length && steps[stepIndex + 1].d <= dates[0]) stepIndex += 1;
  let rate = steps[stepIndex]?.v ?? null;
  const rateData = dates.map((day) => {
    while (stepIndex + 1 < steps.length && steps[stepIndex + 1].d <= day) {
      stepIndex += 1;
      rate = steps[stepIndex].v;
    }
    return rate;
  });
  const snap = (day) => dates.find((item) => item >= day) || dates[dates.length - 1];
  const phases = (payload?.policy?.phases || []).filter((phase) => phase.end >= dates[0]);
  const areas = phases.map((phase) => {
    const start = snap(phase.start);
    const end = snap(phase.end);
    const span = (dates.indexOf(end) - dates.indexOf(start)) / Math.max(1, dates.length - 1);
    const shade = phase.kind === 'up' ? '--plot-pink' : phase.kind === 'down' ? '--plot-teal' : '--plot-slate';
    return [{
      xAxis: start,
      itemStyle: { color: hexToRgba(color(shade), .075) },
      label: {
        show: true, position: 'insideTop', color: C.mute, fontSize: 12, fontFamily: FONT,
        // Short intervals remain identifiable in the tooltip on narrow displays.
        formatter: () => span * (el.clientWidth - 120) > String(phase.label).length * 12 + 12 ? phase.label : '',
      },
    }, { xAxis: end }];
  });
  return create(el, {
    animation: false,
    grid: { left: 6, right: 16, top: 42, bottom: 5, containLabel: true },
    tooltip: tooltip({
      axisPointer: { type: 'line' },
      formatter: (items) => {
        const date = items[0]?.axisValue || '';
        const phase = phases.find((p) => date >= p.start && date <= p.end);
        const rows = items.filter((item) => isNum(item.value)).map((item) => [
          item.seriesName, fmtNum(item.value) + (item.seriesName === '政策利率中点' ? '%' : ''), item.color,
        ]);
        return plotTip(date + (phase ? ' · ' + phase.label : ''), rows);
      },
    }),
    legend: legend({
      formatter: (name) => el.clientWidth < 400 && name === '政策利率中点' ? '利率中点' : name,
      data: [...indexes.map((item) => item.label), '政策利率中点'],
    }),
    xAxis: {
      type: 'category',
      data: dates,
      boundaryGap: false,
      axisLabel: {
        formatter: (value) => String(value).slice(0, 7),
        interval: Math.max(0, Math.floor(dates.length / 8) - 1),
      },
      axisLine: { lineStyle: { color: C.border } },
      axisTick: { show: false },
    },
    yAxis: [
      {
        type: 'log',
        min: 400,
        max: 10000,
        splitNumber: 5,
        axisLabel: {
          formatter: (value) => (value >= 1000 ? `${Number(value) / 1000}k` : String(value)),
        },
        splitLine: { lineStyle: { color: C.grid } },
      },
      {
        type: 'value',
        min: 0,
        max: 6,
        position: 'right',
        axisLabel: { formatter: '{value}%' },
        splitLine: { show: false },
      },
    ],
    series: [
      ...indexes.map((item, index) => ({
        name: item.label,
        type: 'line',
        data: dates.map((day) => maps[item.id]?.get(day) ?? null),
        showSymbol: false,
        connectNulls: false,
        smooth: false,
        lineStyle: { width: index === 0 ? 1.7 : 1.4, color: indexColors[item.id] || undefined },
        itemStyle: { color: indexColors[item.id] || undefined },
        markArea: index === 0 && areas.length ? { silent: true, data: areas } : undefined,
      })),
      {
        name: '政策利率中点',
        type: 'line',
        step: 'end',
        yAxisIndex: 1,
        data: rateData,
        showSymbol: false,
        silent: true,
        lineStyle: { width: 1.8, color: rateColor },
        itemStyle: { color: rateColor },
        z: 4,
      },
    ],
  });
}

export function chinaCycleBars(el, payload) {
  const indexColors = chinaIndexColors();
  const segments = (payload?.segments || []).filter((item) => item?.label);
  const indexes = (payload?.indexes || []).filter((item) => indexColors[item.id]);
  if (!el || !segments.length || !indexes.length) return null;
  return create(el, {
    animation: false,
    grid: { left: 6, right: 6, top: 22, bottom: 2, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: color('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
      borderColor: color('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
      borderWidth: 1,
      padding: [8, 11],
      textStyle: { color: C.text, fontSize: 12, fontFamily: FONT },
      formatter: (params) => {
        const row = segments[params?.[0]?.dataIndex];
        if (!row) return '';
        const lines = (params || [])
          .filter((item) => isNum(item.value))
          .map((item) => `${item.marker} ${esc(item.seriesName)}：${fmtPct(item.value, 1)}`)
          .join('<br/>');
        return `<div style="margin-bottom:3px;color:${C.mute}">${esc(row.label)} · ${esc(row.range)}</div>${lines}`;
      },
    },
    xAxis: {
      type: 'category',
      data: segments.map((item) => `${item.label}\n${item.range}`),
      axisLabel: {
        lineHeight: 14,
        formatter: (value) => value,
      },
      axisLine: { lineStyle: { color: C.border } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { formatter: '{value}%' },
      splitLine: { lineStyle: { color: C.grid, type: [3, 3] } },
    },
    series: indexes.map((item) => ({
      name: item.label,
      type: 'bar',
      barMaxWidth: 18,
      labelLayout: { hideOverlap: true },
      data: segments.map((row) => {
        const value = row.returns?.[item.id];
        return {
          value,
          itemStyle: {
            ...barPoint(value, indexColors[item.id])?.itemStyle,
          },
          label: {
            show: isNum(value),
            position: Number(value) >= 0 ? 'top' : 'bottom',
            formatter: fmtPct(value, 0),
            color: C.mute,
            fontSize: 11,
            fontFamily: FONT,
          },
        };
      }),
    })),
  });
}

export function annualReturnsChart(el, rows = []) {
  const clean = (rows || []).filter((item) => item && item.year && isNum(item.portfolio));
  if (!clean.length) return null;
  const up = color('--chart-up');
  const down = color('--chart-down');
  const benchmarkColor = color('--plot-gold');
  const hasBenchmark = clean.some((item) => isNum(item.benchmark));
  return create(el, {
    tooltip: tooltip({
      formatter: (params) => {
        const index = params?.[0]?.dataIndex;
        const row = clean[index];
        if (!row) return '';
        const rows = [['组合', fmtPct(row.portfolio), row.portfolio >= 0 ? up : down]];
        if (isNum(row.benchmark)) rows.push(['基准', fmtPct(row.benchmark), benchmarkColor]);
        return plotTip(`${row.year} 年`, rows);
      },
    }),
    legend: legend({ data: ['组合', ...(hasBenchmark ? ['基准'] : [])] }),
    grid: { left: 6, right: 22, top: 42, bottom: 5, containLabel: true },
    xAxis: categoryAxis(clean.map((item) => String(item.year)), { boundaryGap: true }),
    yAxis: valueAxis({ scale: false, axisLabel: { formatter: (v) => tickLabel(v, '%') } }),
    series: [
      {
        name: '组合',
        type: 'bar',
        data: clean.map((item) => {
          const value = Number(item.portfolio);
          return barPoint(value, value >= 0 ? up : down);
        }),
        barMaxWidth: 22,
      },
      hasBenchmark
        ? {
            name: '基准',
            type: 'line',
            data: clean.map((item) => (isNum(item.benchmark) ? Number(item.benchmark) : null)),
            symbol: 'circle',
            symbolSize: 4,
            connectNulls: false,
            lineStyle: { width: 1.2, color: benchmarkColor, type: 'dashed' },
            itemStyle: { color: benchmarkColor },
          }
        : { type: 'line', data: [] },
    ],
  });
}

// One shared date axis. Each line receives its own return or level series.
export function researchLines(el, dates, lines, percent = true) {
  const label = (value) => percent ? fmtPct(value) : fmtNum(value, 2);
  return create(el, {
    animation: false,
    grid: { left: percent ? 49 : 65, top: 19, right: percent ? 75 : 68, bottom: 32 },
    tooltip: tooltip({
      axisPointer: { type: 'cross', crossStyle: { color: C.mute, type: 'dashed' } },
      formatter(items) {
        const rows = items.filter((p) => isNum(p.value)).sort((a, b) => b.value - a.value);
        return plotTip(items[0]?.name, rows.map((p) => [p.seriesName, label(p.value), p.color]));
      },
    }),
    xAxis: categoryAxis(dates, {
      axisLine: { onZero: false, lineStyle: { color: C.border } },
      axisLabel: { interval: Math.max(1, Math.ceil(dates.length / Math.max(3, Math.floor(el.clientWidth / 80)))) - 1,
        formatter: (v) => v.slice(5), margin: 13 },
      splitLine: { show: true, lineStyle: { color: C.grid, width: .7 } },
    }),
    yAxis: valueAxis({
      position: 'left', splitNumber: 5, splitLine: { lineStyle: { color: C.grid } },
      axisLabel: { margin: 10, formatter: (v) => tickLabel(v, percent ? '%' : '') },
    }),
    series: lines.map(({ name, data, color: hex }, i) => ({
      name, data, type: 'line', showSymbol: false, smooth: false,
      lineStyle: { width: percent || !i ? 2 : 1.4, color: hex },
      itemStyle: { color: hex }, emphasis: { focus: 'series' },
      areaStyle: !percent && !i ? { color: areaGradient(hex, .27) } : undefined,
      endLabel: {
        show: true, formatter: name, distance: 6, fontFamily: FONT, fontSize: 12,
        fontWeight: 650, color: '#fff', backgroundColor: hex, borderRadius: 3,
        padding: [4, 6], textBorderWidth: 0,
      },
      labelLayout: { moveOverlap: 'shiftY' },
    })),
  });
}

export function fiscalChart(el, rows) {
  const colors = palette();
  return create(el, {
    color: [colors[0], colors[2], colors[3]],
    grid: { left: 6, top: 45, right: 8, bottom: 4, containLabel: true },
    legend: legend({ left: 0 }),
    tooltip: tooltip({ valueFormatter: (v) => fmtNum(v, 1) + ' 亿美元' }),
    xAxis: categoryAxis(rows.map((item) => item.date.slice(0, 7)), { boundaryGap: true }),
    yAxis: valueAxis({ scale: false }),
    series: [['ocf', '经营现金流'], ['capex', '资本开支'], ['fcf', '自由现金流']].map(([key, name]) => ({
      name, type: 'bar', barMaxWidth: 22,
      data: rows.map((r) => isNum(r[key]) ? barPoint((key === 'capex' ? Math.abs(r[key]) : r[key]) / 1e8) : null),
    })),
  });
}
