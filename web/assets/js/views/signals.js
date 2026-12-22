import { api } from '../api.js';
import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { $, $$, esc, fmtNum, tone, isNum, cssVar } from '../utils.js';
import { asOfBadge, bindSections, briefLink, viewHead } from './common.js';
import { mountVixSection } from './vix-section.js';

export const meta = {
  title: '市场信号',
  eyebrow: 'SIGNAL LAB',
};

function pct(value, digits = 1) {
  return isNum(value) ? `${fmtNum(value, digits)}%` : '—';
}

function signedPct(value, digits = 1) {
  return isNum(value) ? `${Number(value) > 0 ? '+' : ''}${fmtNum(value, digits)}%` : '—';
}

function signedNum(value, digits = 2) {
  return isNum(value) ? `${Number(value) > 0 ? '+' : ''}${fmtNum(value, digits)}` : '—';
}

function bp(value, digits = 0) {
  return isNum(value) ? `${fmtNum(value, digits)} bp` : '—';
}

function signedBp(value) {
  return isNum(value) ? `${signedNum(value, 0)} bp` : '—';
}

function signedPp(value, digits = 1) {
  return isNum(value) ? `${Number(value) > 0 ? '+' : ''}${fmtNum(value, digits)} pp` : '—';
}

function pe(value) {
  return isNum(value) ? `${fmtNum(value, 1)}x` : '—';
}

function integer(value) {
  return isNum(value) ? fmtNum(value, 0) : '—';
}

function valueClass(value, pivot = 0) {
  return isNum(value) ? tone(Number(value) - pivot) : '';
}

function kv(label, value, sub = '', className = '') {
  return `<div class="kv"><span>${esc(label)}</span><b class="${className}">${value}</b>${sub ? `<em>${esc(sub)}</em>` : ''}</div>`;
}

function pointsToLines(points, name) {
  const rows = points || [];
  return {
    dates: rows.map((point) => point.d),
    series: [{ name, values: rows.map((point) => (isNum(point.v) ? Number(point.v) : null)) }],
  };
}

function movingAverage(points, window = 50) {
  const values = points || [];
  const output = [];
  let total = 0;
  let count = 0;
  for (let index = 0; index < values.length; index += 1) {
    if (isNum(values[index].v)) {
      total += Number(values[index].v);
      count += 1;
    }
    if (index >= window) {
      if (isNum(values[index - window].v)) {
        total -= Number(values[index - window].v);
        count -= 1;
      }
    }
    output.push({
      d: values[index].d,
      v: index >= window - 1 && count === window ? total / window : null,
    });
  }
  return output;
}

const RANGE_LABELS = {
  '1m': '近 1 月',
  '3m': '近 3 月',
  '6m': '近 6 月',
  ytd: '年内',
  '1y': '近 1 年',
};

function rangeStart(dates, range) {
  if (!dates.length) return 0;
  if (range === '1m') return Math.max(0, dates.length - 21);
  if (range === '3m') return Math.max(0, dates.length - 63);
  if (range === '6m') return Math.max(0, dates.length - 126);
  if (range === '1y') return Math.max(0, dates.length - 252);
  const year = String(dates[dates.length - 1]).slice(0, 4);
  const index = dates.findIndex((day) => day >= `${year}-01-01`);
  return index >= 0 ? index : 0;
}

function relativePerformance(raw, range) {
  const dates = raw?.dates || [];
  const series = raw?.series || [];
  const start = rangeStart(dates, range);
  return {
    dates: dates.slice(start),
    series: series.map((item) => {
      const values = (item.values || []).slice(start);
      const base = values.find((value) => isNum(value) && Number(value) > 0);
      return {
        name: item.name,
        values: values.map((value) =>
          isNum(value) && base ? (Number(value) / Number(base) - 1) * 100 : null,
        ),
      };
    }),
  };
}

function slicePoints(points, range) {
  const rows = points || [];
  return rows.slice(rangeStart(rows.map((point) => point.d), range));
}

function sliceMulti(raw, range) {
  const dates = raw?.dates || [];
  const start = rangeStart(dates, range);
  return {
    dates: dates.slice(start),
    series: (raw?.series || []).map((item) => ({
      name: item.name,
      values: (item.values || []).slice(start),
      sample_counts: (item.sample_counts || []).slice(start),
    })),
  };
}

function priceWithMAView(points, range, window, name, maName) {
  const rows = points || [];
  const dates = rows.map((point) => point.d);
  const start = rangeStart(dates, range);
  const average = movingAverage(rows, window);
  return {
    dates: dates.slice(start),
    series: [
      { name, values: rows.slice(start).map((point) => (isNum(point.v) ? Number(point.v) : null)) },
      { name: maName, values: average.slice(start).map((point) => point.v) },
    ],
  };
}

function creditView(points, range) {
  const rows = slicePoints(points, range);
  return {
    dates: rows.map((point) => point.d),
    series: [
      { name: 'IG OAS', values: rows.map((point) => (isNum(point.ig) ? Number(point.ig) : null)) },
      { name: 'HY OAS', values: rows.map((point) => (isNum(point.hy) ? Number(point.hy) : null)) },
    ],
  };
}

function oilView(brent, wti, range) {
  const brentRows = brent || [];
  const wtiRows = wti || [];
  const allDates = [...new Set([...brentRows, ...wtiRows].map((point) => point.d))].sort();
  const dates = allDates.slice(rangeStart(allDates, range));
  const brentMap = new Map(brentRows.map((point) => [point.d, point.v]));
  const wtiMap = new Map(wtiRows.map((point) => [point.d, point.v]));
  const averageMap = new Map(movingAverage(brentRows, 200).map((point) => [point.d, point.v]));
  return {
    dates,
    series: [
      { name: '布伦特', values: dates.map((day) => (isNum(brentMap.get(day)) ? Number(brentMap.get(day)) : null)) },
      { name: 'WTI', values: dates.map((day) => (isNum(wtiMap.get(day)) ? Number(wtiMap.get(day)) : null)) },
      { name: '布伦特 200DMA', values: dates.map((day) => averageMap.get(day) ?? null) },
    ],
  };
}

function tooltipBase(formatter, pointer = 'line') {
  return {
    trigger: 'axis',
    axisPointer: { type: pointer },
    backgroundColor: cssVar('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
    borderColor: cssVar('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
    borderWidth: 1,
    padding: [8, 11],
    textStyle: { color: cssVar('--text', '#e6edf7'), fontSize: 12 },
    formatter,
  };
}

function multiLineChart(el, raw, { unit = '%', digits = 1, name = '', yMin, yMax, areaIndex = -1, marks = [] } = {}) {
  const dates = raw?.dates || [];
  const series = raw?.series || [];
  if (!el || !dates.length || !series.some((item) => (item.values || []).some(isNum))) return null;
  const colors = charts.palette();
  const format = (value) => `${fmtNum(value, digits)}${unit}`;
  const markData = (marks || []).filter((mark) => isNum(mark.value)).map((mark) => ({
    yAxis: mark.value,
    label: {
      show: true,
      position: 'insideEndTop',
      formatter: mark.label,
      color: mark.color || cssVar('--text-mute', '#7e9ab8'),
      fontSize: 9.5,
      padding: [1, 3],
    },
    lineStyle: {
      color: mark.color || cssVar('--text-mute', '#7e9ab8'),
      opacity: 0.4,
      width: 0.9,
      type: [4, 4],
    },
  }));
  return charts.create(el, {
    animationDuration: 160,
    animationDurationUpdate: 160,
    color: colors,
    grid: { left: 8, right: 14, top: 32, bottom: 2, containLabel: true },
    legend: {
      type: 'scroll',
      top: 0,
      left: 0,
      right: 0,
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 8,
      textStyle: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
      data: series.map((item) => item.name),
    },
    tooltip: tooltipBase((params) => {
      const rows = (params || [])
        .filter((item) => isNum(item.value))
        .map((item) => {
          const sampleCount = series[item.seriesIndex]?.sample_counts?.[item.dataIndex];
          const sample = isNum(sampleCount) ? ` · 样本 ${integer(sampleCount)}` : '';
          return `${item.marker} ${esc(item.seriesName)}：${format(item.value)}${sample}`;
        })
        .join('<br/>');
      return `${params?.[0]?.axisValueLabel || ''}<br/>${rows}`;
    }),
    xAxis: {
      type: 'category',
      data: dates,
      boundaryGap: false,
      axisLabel: {
        color: cssVar('--text-mute', '#7e9ab8'),
        fontSize: 10,
        hideOverlap: true,
        formatter: (value) => String(value).slice(5),
      },
      axisLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      min: yMin,
      max: yMax,
      scale: true,
      axisLabel: {
        color: cssVar('--text-mute', '#7e9ab8'),
        fontSize: 10,
        formatter: (value) => `${fmtNum(value, unit === '%' || unit === ' bp' ? 0 : 1)}${unit}`,
      },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    series: series.map((item, index) => ({
      name: item.name,
      type: 'line',
      data: item.values,
      showSymbol: false,
      connectNulls: false,
      smooth: false,
      lineStyle: { width: index === 0 ? 1.9 : 1.4, color: colors[index % colors.length] },
      itemStyle: { color: colors[index % colors.length] },
      areaStyle: index === areaIndex ? { color: colors[index % colors.length], opacity: 0.1 } : undefined,
      markLine: markData.length && index === 0 ? { silent: true, symbol: 'none', data: markData } : undefined,
    })),
    graphic: name
      ? [{
          type: 'text',
          right: 10,
          top: 4,
          style: { text: name, fill: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
        }]
      : undefined,
  });
}

function changeBarChart(el, points, { name = '', unit = ' bp', digits = 0 } = {}) {
  const rows = points || [];
  if (!el || !rows.some((point) => isNum(point.v))) return null;
  const up = cssVar('--up', '#34d399');
  const down = cssVar('--down', '#f65c6c');
  return charts.create(el, {
    animationDuration: 160,
    animationDurationUpdate: 160,
    grid: { left: 8, right: 14, top: 24, bottom: 2, containLabel: true },
    tooltip: tooltipBase((params) => {
      const point = rows[params?.[0]?.dataIndex];
      return point ? `${esc(point.d)}<br/>${esc(name)}：${signedNum(point.v, digits)}${unit}` : '';
    }, 'shadow'),
    xAxis: {
      type: 'category',
      data: rows.map((point) => point.d),
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10, hideOverlap: true, formatter: (value) => String(value).slice(5) },
      axisLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10, formatter: (value) => `${fmtNum(value, 0)}${unit}` },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    series: [{
      name,
      type: 'bar',
      data: rows.map((point) => ({
        value: isNum(point.v) ? Number(point.v) : null,
        itemStyle: { color: isNum(point.v) && Number(point.v) < 0 ? down : up, opacity: 0.76 },
      })),
      barMaxWidth: 12,
      markLine: {
        silent: true,
        symbol: 'none',
        label: { show: false },
        lineStyle: { color: cssVar('--text-mute', '#7e9ab8'), opacity: 0.45, width: 1 },
        data: [{ yAxis: 0 }],
      },
    }],
  });
}

function sectorBars(sectors) {
  return (sectors || [])
    .filter((item) => isNum(item.chg_60d))
    .map((item) => ({
      name: `${item.name === '信息技术' ? '科技与通信' : item.name} ${signedPct(item.chg_60d)}`,
      value: item.chg_60d,
    }))
    .slice(0, 11);
}

function weightsChart(el, items) {
  const list = (items || []).filter((item) => isNum(item.value) && Number(item.value) > 0);
  if (!el || !list.length) return null;
  return charts.create(el, {
    color: charts.palette(),
    tooltip: {
      trigger: 'item',
      backgroundColor: cssVar('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
      borderColor: cssVar('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
      borderWidth: 1,
      padding: [8, 11],
      textStyle: { color: cssVar('--text', '#e6edf7'), fontSize: 12.5 },
      formatter: (params) => `${esc(params.name)}：${fmtNum(params.percent, 1)}%`,
    },
    series: [{
      type: 'pie',
      radius: ['58%', '84%'],
      center: ['50%', '48%'],
      padAngle: 1.5,
      itemStyle: { borderColor: cssVar('--chart-panel', '#0b1320'), borderWidth: 2, borderRadius: 3 },
      label: {
        show: true,
        position: 'outside',
        formatter: (params) => `${params.name}\n${fmtNum(params.percent, 1)}%`,
        color: cssVar('--text-dim', '#a8bdd8'),
        fontSize: 10.5,
        lineHeight: 14,
      },
      labelLine: { length: 6, length2: 5, lineStyle: { width: 1 } },
      data: list.map((item) => ({ name: item.name, value: Number(item.value) })),
    }],
  });
}

function valuationChart(el, groups) {
  const list = (groups || []).filter((item) => isNum(item.pe)).map((item) => ({
    ...item,
    name: item.name === '信息技术' ? '科技与通信' : item.name,
  }));
  if (!el || !list.length) return null;
  return charts.create(el, {
    grid: { left: 8, right: 18, top: 8, bottom: 2, containLabel: true },
    tooltip: tooltipBase((params) => {
      const item = params?.[0];
      return item ? `${esc(item.name)}：${fmtNum(item.value, 1)}x` : '';
    }, 'shadow'),
    xAxis: {
      type: 'value',
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 11.5 },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    yAxis: {
      type: 'category',
      data: list.map((item) => item.name),
      inverse: true,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 12 },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: [{
      type: 'bar',
      data: list.map((item) => Number(item.pe)),
      barWidth: 10,
      itemStyle: { color: cssVar('--accent', '#5ad1ff'), borderRadius: 3 },
      label: { show: true, position: 'right', formatter: (params) => `${fmtNum(params.value, 1)}x`, color: cssVar('--text-dim', '#a8bdd8'), fontSize: 11.5 },
    }],
  });
}

function groupCard(title, group) {
  return `
    <div class="cashflow-card">
      <div class="cashflow-head"><span>${esc(title)}</span><small>${integer(group.count)} 只</small></div>
      <div class="signal-kv">
        ${kv('中位 PE', pe(group.median_pe))}
        ${kv('市值加权 PE', pe(group.cap_weighted_pe))}
        ${kv('FCF 收益率', pct(group.fcf_yield))}
        ${kv('FCF 样本', integer(group.fcf_sample))}
      </div>
    </div>`;
}

function retryButton(attribute) {
  return `<button class="btn small" type="button" ${attribute}>重新加载</button>`;
}

function methodRow(label, note) {
  return note ? `<p><strong>${esc(label)}</strong>${esc(note)}</p>` : '';
}

export async function mount(root, params, ctx) {
  const { signal, isActive } = ctx;
  let data;
  let vixData = null;
  try {
    [data, vixData] = await Promise.all([
      api.get('/api/signals/overview', { signal, timeout: 120000 }),
      api.get('/api/volatility/overview', { signal, timeout: 60000 }).catch((error) => {
        if (error?.name === 'AbortError') throw error;
        return { available: false, loadError: error.message || '波动率数据加载失败' };
      }),
    ]);
  } catch (error) {
    if (error?.name === 'AbortError') return undefined;
    root.innerHTML = `<section class="view"><div class="panel">${ui.errorPanel(error.message || '市场信号加载失败')}</div></section>`;
    ui.bindRetry(root, () => ctx.reload());
    return undefined;
  }
  if (!isActive()) return undefined;
  data = data || {};

  const breadth = data.breadth || {};
  const concentration = data.concentration || {};
  const sectors = data.sectors || [];
  const valuation = data.valuation || {};
  const style = data.style || {};
  const energy = data.energy || {};
  const gold = data.gold || {};
  const credit = data.credit || {};
  const volatility = data.volatility || {};
  const commodities = data.commodities || {};
  const dispersion = volatility.dispersion || {};
  const ig = credit.ig || {};
  const hy = credit.hy || {};
  const creditSample = credit.sample || {};

  const styleRaw = style.relative || { dates: [], series: [] };
  const energyRaw = energy.relative || { dates: [], series: [] };
  const brentPoints = commodities.brent?.series || [];
  const wtiPoints = commodities.wti?.series || [];
  const oilSpreadPoints = commodities.brent_wti?.series || [];
  const goldPricePoints = commodities.gold?.series || [];
  const goldRatioSeries = gold.tlt_ratio?.series || [];
  const goldMinersPoints = gold.miners_ratio?.series || [];
  const copperMinersPoints = commodities.copper_miners_ratio?.series || [];

  const seriesOf = (raw, symbol) => (raw?.series || []).find((item) => item.symbol === symbol);
  const seriesReturn = (raw, symbol, window = 21) => {
    const item = seriesOf(raw, symbol);
    if (!item?.values) return null;
    let end = item.values.length - 1;
    while (end >= 0 && !isNum(item.values[end])) end -= 1;
    const start = end - window;
    if (end < 0 || start < 0 || !isNum(item.values[start])) return null;
    const base = Number(item.values[start]);
    const last = Number(item.values[end]);
    return base > 0 ? (last / base - 1) * 100 : null;
  };
  const maDeviation = (raw, symbol, window = 200) => {
    const item = seriesOf(raw, symbol);
    if (!item?.values) return null;
    const values = item.values.filter(isNum).map(Number).slice(-window);
    if (values.length < window) return null;
    const average = values.reduce((total, value) => total + value, 0) / values.length;
    const last = values[values.length - 1];
    return average > 0 ? (last / average - 1) * 100 : null;
  };

  const trendDev = maDeviation(styleRaw, 'SPY', 200);
  const spxReturn1m = seriesReturn(styleRaw, 'SPY', 21);
  const rspReturn1m = seriesReturn(styleRaw, 'RSP', 21);
  const leadership = isNum(rspReturn1m) && isNum(spxReturn1m) ? Number(rspReturn1m) - Number(spxReturn1m) : null;
  const term = vixData?.term || {};
  const termRatio = term.ratio;

  let currentRange = Object.hasOwn(RANGE_LABELS, params.range) ? params.range : 'ytd';
  let breadthPayload = null;
  let breadthState = 'idle';
  let breadthPromise = null;
  let correlationPayload = null;
  let correlationState = 'idle';
  let correlationPromise = null;
  let cashflowState = 'idle';
  let cashflowPayload = null;
  let cashflowPromise = null;

  const rangeControl = `
    <div class="range-switch" data-range-switch aria-label="市场图表区间">
      ${Object.entries(RANGE_LABELS).map(([value, label]) =>
        `<button type="button" data-range="${value}" aria-pressed="${value === currentRange}" class="${value === currentRange ? 'active' : ''}">${label}</button>`,
      ).join('')}
    </div>`;

  const creditColumn = (label, item, observations) => `
    <div class="credit-column">
      <h3>${label}</h3>
      <div class="signal-kv">
        ${kv('当前 OAS', bp(item.current_bp), item.as_of || '观测日期 —')}
        ${kv('30 日变化', signedBp(item.change_30d_bp), '按自然日回溯')}
        ${kv('90 日变化', signedBp(item.change_90d_bp), '按自然日回溯')}
        ${kv('可用窗口分位', pct(item.percentile), `${integer(observations)} 个观测`)}
      </div>
    </div>`;

  function liveSnapshot(payload, vixPayload) {
    const nextStyle = payload?.style?.relative || { dates: [], series: [] };
    const nextBreadth = payload?.breadth || {};
    const nextCredit = payload?.credit || {};
    const nextIg = nextCredit.ig || {};
    const nextHy = nextCredit.hy || {};
    const nextTerm = vixPayload?.term || {};
    const nextTrend = maDeviation(nextStyle, 'SPY', 200);
    const nextSpx = seriesReturn(nextStyle, 'SPY', 21);
    const nextRsp = seriesReturn(nextStyle, 'RSP', 21);
    const nextLead = isNum(nextRsp) && isNum(nextSpx) ? Number(nextRsp) - Number(nextSpx) : null;
    return { nextBreadth, nextCredit, nextIg, nextHy, nextTerm, nextTrend, nextSpx, nextLead };
  }

  function marketStatusHtml(payload, vixPayload) {
    const s = liveSnapshot(payload, vixPayload);
    return `
      <div><span>SPY 相对 200DMA</span><b class="${valueClass(s.nextTrend)}">${signedPct(s.nextTrend)}</b><em>近 1 月 ${signedPct(s.nextSpx)}</em></div>
      <div><span>市场参与度</span><b>${pct(s.nextBreadth.up_ratio)}</b><em>上涨家数占比 · ${integer(s.nextBreadth.change_sample)} 只有效样本</em></div>
      <div><span>等权 − 市值加权</span><b class="${valueClass(s.nextLead)}">${signedPp(s.nextLead)}</b><em>RSP − SPY · 近 1 月</em></div>
      <div><span>VIX3M / VIX</span><b>${isNum(s.nextTerm.ratio) ? fmtNum(s.nextTerm.ratio, 3) : '—'}</b><em>VIX3M − VIX ${signedNum(s.nextTerm.spread)} 点</em></div>
      <div><span>HY OAS</span><b>${bp(s.nextHy.current_bp)}</b><em>30 日 ${signedBp(s.nextHy.change_30d_bp)}</em></div>`;
  }

  function creditHtml(payload) {
    const sample = payload?.credit?.sample || {};
    return `${creditColumn('IG', payload?.credit?.ig || {}, sample.ig_observations)}${creditColumn('HY', payload?.credit?.hy || {}, sample.hy_observations)}`;
  }

  function confirmationHtml(payload, vixPayload) {
    const s = liveSnapshot(payload, vixPayload);
    return `
      <div><span>OAS</span><b>IG ${bp(s.nextIg.current_bp)} · HY ${bp(s.nextHy.current_bp)}</b><em>HY 30 日 ${signedBp(s.nextHy.change_30d_bp)}</em></div>
      <div><span>SPY</span><b>${signedPct(s.nextTrend)}</b><em>相对 200DMA · 近 1 月 ${signedPct(s.nextSpx)}</em></div>
      <div><span>VIX 期限</span><b>${isNum(s.nextTerm.ratio) ? fmtNum(s.nextTerm.ratio, 3) : '—'}</b><em>VIX3M / VIX · 价差 ${signedNum(s.nextTerm.spread)} 点</em></div>
      <div><span>宽度</span><b>${pct(s.nextBreadth.up_ratio)}</b><em>上涨占比 · 60 日中位 ${signedPct(s.nextBreadth.median_chg_60d)}</em></div>`;
  }

  const energyStats = (energy.etfs || []).map((item) => `
    <span class="energy-chip"><b>${esc(item.name)}</b>${signedPct(item.chg_ytd)}<em>60 日 ${signedPct(item.chg_60d)} · ${isNum(item.price) ? `$${fmtNum(item.price, 2)}` : '—'}</em></span>`,
  ).join('');

  root.innerHTML = `
    <section class="view signal-page">
      ${viewHead({
        eyebrow: 'SIGNAL LAB',
        title: '市场信号',
        sub: '风险定价、市场内部、估值样本与跨资产事实。',
        actions: `<span data-live="asof">${asOfBadge(data.as_of)}</span>${briefLink}`,
      })}

      <section class="market-status" aria-label="市场状态事实摘要">
        <div class="market-status-head"><h3>市场状态</h3><span>事实快照</span></div>
        <div class="market-status-grid" data-live="market-status">${marketStatusHtml(data, vixData)}</div>
      </section>

      <div class="section-holder">
      <div class="section-tabs" data-sections role="group" aria-label="信号专题"></div>
      <div class="signal-range-bar">
        <p><strong>市场图表区间</strong><span>适用于价格、利差、宽度与比值；波动率独立设置</span></p>
        ${rangeControl}
      </div>

      <div data-section="risk" data-label="风险定价">
      <div class="signal-grid">
        <section class="panel span-8">
          <div class="panel-head"><div class="panel-title">信用利差 <span class="sub">IG / HY 同轴 bp · HY 30 日变化</span></div></div>
          <div class="panel-body tight">
            <div class="chart credit-primary-chart" data-credit></div>
            <div class="chart-subhead">HY OAS 30 日变化 <span>bp · 零轴</span></div>
            <div class="chart credit-change-chart" data-credit-change></div>
          </div>
        </section>
        <section class="panel span-4">
          <div class="panel-head"><div class="panel-title">信用样本 <span class="sub">实际可用窗口与观测数</span></div></div>
          <div class="panel-body tight">
            <div class="credit-summary" data-live="credit">${creditHtml(data)}</div>
            <div class="sample-foot">
              <span>样本起止</span><b>${esc(creditSample.start || '—')} — ${esc(creditSample.end || '—')}</b>
              <span>合并观测</span><b>${integer(creditSample.observations)} 个日期</b>
            </div>
            ${credit.missing?.ig || credit.missing?.hy ? '<div class="signal-note">部分信用序列暂不可用，图表保留缺失日期且不跨缺口连线。</div>' : ''}
          </div>
        </section>
      </div>


      <div class="signal-grid risk-confirmation-grid">
        <section class="panel span-12 market-confirmation">
          <div class="panel-head"><div class="panel-title">市场确认 <span class="sub">并列事实，不形成评分</span></div></div>
          <div class="panel-body tight">
            <div class="confirmation-grid" data-live="confirmation">${confirmationHtml(data, vixData)}</div>
            <details class="signal-disclosure" data-correlation-details>
              <summary><span>当前大市值股票样本平均相关性</span><small>21 日窗口 · 首次展开计算</small></summary>
              <div class="signal-disclosure-body" data-correlation-body>
                ${ui.emptyState('相关性尚未计算', '首次展开后读取当前大市值股票样本；重复展开不会重复请求。')}
              </div>
            </details>
          </div>
        </section>
      </div>

      </div>
      <div data-section="vix" data-label="波动率" data-vix-section></div>
      <div data-section="breadth" data-label="宽度与轮动">
      <div class="signal-grid">
        <section class="panel span-8">
          <div class="panel-head"><div class="panel-title">市场宽度走势 <span class="sub">50 / 200 日均线之上比例与上涨家数占比</span></div></div>
          <div class="panel-body tight">
            <div data-breadth-trend class="signal-lazy breadth-trend-box">
              <div class="signal-loading">正在计算宽度走势…</div>
            </div>
            <div class="signal-note">当前大市值股票样本近似宽基成分；占比为 0–100%，缺失样本不补齐。</div>
          </div>
        </section>
        <section class="panel span-4">
          <div class="panel-head"><div class="panel-title">宽度快照与离散度 <span class="sub">当前横截面</span></div></div>
          <div class="panel-body tight">
            <div class="signal-kv">
              ${kv('上涨 / 下跌 / 平盘', `${integer(breadth.advancers)} / ${integer(breadth.decliners)} / ${integer(breadth.unchanged)}`)}
              ${kv('中位涨跌', signedPct(breadth.median_change), '', valueClass(breadth.median_change))}
              ${kv('距 52 周高点 ≤5%', pct(breadth.within_5pct_high), `${integer(breadth.off_high_sample)} 个样本`)}
              ${kv('距 52 周低点 ≤10%', pct(breadth.within_10pct_low), `${integer(breadth.off_low_sample)} 个样本`)}
              ${kv('52 周新高 / 新低', `${integer(breadth.new_highs)} / ${integer(breadth.new_lows)}`)}
              ${kv('60 日中位涨跌', signedPct(breadth.median_chg_60d), `${integer(breadth.chg_60d_sample)} 个样本`, valueClass(breadth.median_chg_60d))}
              ${kv('60 日离散度', isNum(dispersion.std_60d) ? pct(dispersion.std_60d, 2) : '—', `P25 ${signedPct(dispersion.p25_60d)} / P75 ${signedPct(dispersion.p75_60d)}`)}
              ${kv('横截面样本', integer(breadth.sample))}
            </div>
          </div>
        </section>

        <section class="panel span-6">
          <div class="panel-head"><div class="panel-title">板块轮动 <span class="sub">板块内个股 60 日涨跌中位数</span></div></div>
          <div class="panel-body tight"><div class="chart sector-chart" data-sectors></div></div>
        </section>
        <section class="panel span-6">
          <div class="panel-head"><div class="panel-title">集中度 <span class="sub">科技与通信、防御与前十大市值权重</span></div></div>
          <div class="panel-body tight">
            <div class="chart weight-chart" data-weights></div>
            <div class="chart top10-chart" data-top10></div>
            <div class="signal-note">科技与通信 ${pct(concentration.tech_weight)} · 防御 ${pct(concentration.defensive_weight)} · 其他 ${pct(concentration.other_weight)} · 前十大 ${pct(concentration.top10_weight)}</div>
          </div>
        </section>

        <section class="panel span-6">
          <div class="panel-head"><div class="panel-title">风格因子 <span class="sub">红利贵族、动量、等权与宽基相对表现</span></div></div>
          <div class="panel-body tight"><div class="chart medium-chart" data-style-relative></div></div>
        </section>
        <section class="panel span-6">
          <div class="panel-head"><div class="panel-title">能源与矿业 <span class="sub">XLE 与矿业 ETF 相对表现</span></div></div>
          <div class="panel-body tight">
            <div class="chart energy-chart" data-energy></div>
            <div class="energy-stats">${energyStats}</div>
            <div class="signal-note">${energy.sector ? `能源板块 60 日中位 ${signedPct(energy.sector.chg_60d)} · 市值权重 ${pct(energy.sector.weight)}` : '能源板块样本暂不可用'}</div>
          </div>
        </section>
      </div>

      </div>
      <div data-section="valuation" data-label="估值与现金流">
      <div class="signal-grid">
        <section class="panel span-12">
          <div class="panel-head"><div class="panel-title">估值横截面 <span class="sub">正盈利样本与市值加权覆盖率</span></div></div>
          <div class="panel-body tight valuation-layout">
            <div class="signal-kv valuation-facts">
              ${kv('等权 PE', pe(valuation.equal_weight_pe), '有效正盈利样本中位数')}
              ${kv('市值加权 PE', pe(valuation.cap_weighted_pe), '仅计入有效正盈利样本')}
              ${kv('正盈利样本', `${integer(valuation.positive_pe_sample ?? valuation.pe_sample)} 只`)}
              ${kv('市值覆盖率', pct(valuation.cap_weighted_pe_coverage), '正盈利样本市值 / 全部样本市值')}
            </div>
            <div class="chart valuation-chart" data-valuation></div>
          </div>
        </section>
        <details class="panel signal-disclosure span-12" data-cashflow-details>
          <summary><span>头部非金融样本 FCF</span><small>最近财年 · 首次展开读取</small></summary>
          <div class="signal-disclosure-body" data-cashflow-body>
            ${ui.emptyState('自由现金流样本尚未读取', '首次展开后读取头部非金融样本；重复展开不会重复请求。')}
          </div>
        </details>
      </div>

      </div>
      <div data-section="cross" data-label="跨资产验证">
      <div class="signal-grid">
        <section class="panel span-8">
          <div class="panel-head"><div class="panel-title">黄金、实际利率与美债 <span class="sub">GLD · 10 年期实际利率 · GLD / TLT</span></div></div>
          <div class="panel-body tight">
            <div class="signal-kv cross-facts">
              ${kv('GLD', isNum(gold.price) ? `$${fmtNum(gold.price, 2)}` : '—', `年内 ${signedPct(gold.ytd)} · 200DMA ${signedPct(gold.ma200_dev)}`)}
              ${kv('10 年期实际利率', isNum(gold.real_yield?.value) ? pct(gold.real_yield.value, 2) : '—', `较 1 月前 ${signedNum(gold.real_yield?.change_1m)} 个百分点`)}
              ${kv('GLD / 实际利率相关性', isNum(gold.real_yield?.corr_90d) ? fmtNum(gold.real_yield.corr_90d, 3) : '—', '近 90 个共同交易日')}
              ${kv('GLD / TLT', isNum(gold.tlt_ratio?.value) ? fmtNum(gold.tlt_ratio.value, 3) : '—', `TLT 年内 ${signedPct(gold.tlt_ytd)}`)}
            </div>
            <div class="cross-chart-pair">
              <div><div class="chart-subhead">GLD 与 200DMA</div><div class="chart cross-chart" data-gold-price></div></div>
              <div><div class="chart-subhead">GLD / TLT 与 50DMA</div><div class="chart cross-chart" data-gold-ratio></div></div>
            </div>
          </div>
        </section>
        <section class="panel span-4">
          <div class="panel-head"><div class="panel-title">黄金矿业收盘比 <span class="sub">GDX / GLD</span></div></div>
          <div class="panel-body tight">
            <div class="chart ratio-chart" data-gold-miners-ratio></div>
            <div class="signal-kv compact-kv">
              ${kv('当前比值', isNum(gold.miners_ratio?.value) ? fmtNum(gold.miners_ratio.value, 3) : '—')}
              ${kv('GDX 60 日', signedPct((gold.miners || []).find((item) => item.symbol === 'GDX')?.chg_60d))}
              ${kv('GDXJ 60 日', signedPct((gold.miners || []).find((item) => item.symbol === 'GDXJ')?.chg_60d))}
            </div>
          </div>
        </section>

        <section class="panel span-6">
          <div class="panel-head"><div class="panel-title">原油与价差 <span class="sub">布伦特 / WTI · 布伦特 − WTI</span></div></div>
          <div class="panel-body tight">
            <div class="chart oil-chart" data-brent></div>
            <div class="chart-subhead">布伦特 − WTI <span>美元 / 桶</span></div>
            <div class="chart spread-chart" data-oil-spread></div>
            <div class="signal-kv compact-kv">
              ${kv('布伦特', isNum(commodities.brent?.value) ? fmtNum(commodities.brent.value, 2) : '—', `200DMA ${signedPct(commodities.brent?.ma200_dev)}`)}
              ${kv('WTI', isNum(commodities.wti?.value) ? fmtNum(commodities.wti.value, 2) : '—', `200DMA ${signedPct(commodities.wti?.ma200_dev)}`)}
              ${kv('布伦特 − WTI', isNum(commodities.brent_wti?.value) ? fmtNum(commodities.brent_wti.value, 2) : '—', '美元 / 桶')}
            </div>
          </div>
        </section>
        <section class="panel span-6">
          <div class="panel-head"><div class="panel-title">铜矿股收盘比 <span class="sub">COPX / CPER</span></div></div>
          <div class="panel-body tight">
            <div class="chart ratio-chart" data-copper-miners-ratio></div>
            <div class="signal-kv compact-kv">
              ${kv('当前比值', isNum(commodities.copper_miners_ratio?.value) ? fmtNum(commodities.copper_miners_ratio.value, 3) : '—')}
              ${kv('CPER 200DMA', signedPct(commodities.copper?.ma200_dev), '铜价相对均线', valueClass(commodities.copper?.ma200_dev))}
              ${kv('COPX 60 日', signedPct((commodities.miners || []).find((item) => item.symbol === 'COPX')?.chg_60d))}
            </div>
          </div>
        </section>
      </div>

      </div></div>
      <details class="signal-method">
        <summary>方法、口径与来源审计 <span>计算窗口、代理定义和样本限制</span></summary>
        <div>
          ${methodRow('信用：', credit.note)}
          ${methodRow('估值：', valuation.note)}
          ${methodRow('风格：', style.note)}
          ${methodRow('能源：', energy.note)}
          ${methodRow('黄金：', gold.note)}
          ${methodRow('商品：', commodities.note)}
          ${methodRow('波动率：', vixData?.note)}
          <p><strong>宽度与相关性：</strong>使用当前大市值股票样本；历史成分变化未完整还原，存在幸存者偏差。</p>
        </div>
      </details>
    </section>`;

  let vixSection;
  let visibleSection;
  let latestVix = vixData;

  const breadthTrendBox = $('[data-breadth-trend]', root);
  const correlationDetails = $('[data-correlation-details]', root);
  const correlationBox = $('[data-correlation-body]', root);
  const cashflowDetails = $('[data-cashflow-details]', root);
  const cashflowBox = $('[data-cashflow-body]', root);

  function showEmpty(selector, title, detail) {
    const el = typeof selector === 'string' ? $(selector, root) : selector;
    if (el) el.innerHTML = ui.emptyState(title, detail);
  }

  function renderSnapshotCharts() {
    const sectorEl = $('[data-sectors]', visibleSection);
    if (sectorEl && !charts.barListChart(sectorEl, sectorBars(sectors))) {
      showEmpty(sectorEl, '暂无板块轮动数据', '板块内个股历史样本不足。');
    }
    const weightsEl = $('[data-weights]', visibleSection);
    if (weightsEl && !weightsChart(weightsEl, [
      { name: '科技与通信', value: concentration.tech_weight },
      { name: '防御', value: concentration.defensive_weight },
      { name: '其他', value: concentration.other_weight },
    ])) showEmpty(weightsEl, '暂无权重数据', '市值集中度快照暂不可用。');

    const top10El = $('[data-top10]', visibleSection);
    if (top10El) {
      const items = (concentration.top10 || []).filter((item) => isNum(item.weight)).map((item) => ({
        name: `${item.symbol} · ${fmtNum(item.weight, 1)}%`,
        value: item.weight,
      }));
      if (!charts.barListChart(top10El, items, { tone: 'allocation' })) {
        showEmpty(top10El, '暂无前十大权重', '成分股市值数据暂不可用。');
      }
    }
    const valuationEl = $('[data-valuation]', visibleSection);
    if (valuationEl && !valuationChart(valuationEl, valuation.groups)) {
      showEmpty(valuationEl, '暂无估值横截面', '有效正盈利 PE 样本不足。');
    }
  }

  function renderBreadth(range) {
    if (visibleSection?.dataset.section !== 'breadth' || !breadthTrendBox || !breadthPayload) return;
    charts.clear($('[data-breadth-trend-chart]', breadthTrendBox));
    const payload = breadthPayload;
    const trend = payload.breadth_trend;
    if (!payload.available || !trend?.dates?.length || !trend?.series?.length) {
      breadthTrendBox.innerHTML = ui.emptyState('暂无可用的宽度走势', `实际有效样本 ${integer(payload.sample ?? trend?.sample)} 只，当前历史样本不足。`);
      return;
    }
    const sliced = sliceMulti(trend, range);
    breadthTrendBox.innerHTML = '<div class="chart breadth-trend-chart" data-breadth-trend-chart></div>';
    const el = $('[data-breadth-trend-chart]', breadthTrendBox);
    if (!multiLineChart(el, sliced, {
      unit: '%',
      digits: 0,
      yMin: 0,
      yMax: 100,
      areaIndex: 2,
      name: `实际样本 ${integer(payload.sample ?? trend.sample)} 只`,
      marks: [{ value: 50, label: '50%' }],
    })) showEmpty(el, '暂无可用的宽度走势', '所选区间缺少有效样本。');
  }

  function renderCorrelation(range) {
    if (visibleSection?.dataset.section !== 'risk' || !correlationBox || !correlationPayload || !correlationDetails?.open) return;
    charts.clear($('[data-correlation]', correlationBox));
    const payload = correlationPayload;
    if (!payload.available || !payload.series?.length) {
      correlationBox.innerHTML = ui.emptyState('暂无可用的相关性数据', `实际有效样本 ${integer(payload.sample)} 只，不足以构建 ${integer(payload.window ?? 21)} 日窗口。`);
      return;
    }
    const raw = {
      dates: payload.series.map((point) => point.d),
      series: [{ name: '平均相关性', values: payload.series.map((point) => point.v) }],
    };
    correlationBox.innerHTML = `
      <div class="signal-kv correlation-facts">
        ${kv('当前平均相关性', fmtNum(payload.current, 3))}
        ${kv('历史分位', pct(payload.percentile))}
        ${kv('实际样本 / 窗口', `${integer(payload.sample)} 只 / ${integer(payload.window ?? 21)} 日`)}
        ${kv('区间中位', fmtNum(payload.median, 3), `范围 ${fmtNum(payload.min, 3)}–${fmtNum(payload.max, 3)}`)}
      </div>
      <div class="chart correlation-chart" data-correlation></div>
      <div class="signal-note">当前成分快照存在幸存者偏差，不包含历史退市或被调出的股票；结果不是全市场历史成分相关性。</div>`;
    const el = $('[data-correlation]', correlationBox);
    if (!multiLineChart(el, sliceMulti(raw, range), {
      unit: '',
      digits: 3,
      name: `滚动 ${integer(payload.window ?? 21)} 日`,
      areaIndex: 0,
      marks: [{ value: payload.median, label: `中位 ${fmtNum(payload.median, 3)}` }],
    })) showEmpty(el, '所选区间暂无相关性', '有效共同交易日不足。');
  }

  function renderRangeCharts(range) {
    const styleEl = $('[data-style-relative]', visibleSection);
    if (styleEl && !multiLineChart(styleEl, relativePerformance(styleRaw, range), {
      name: `${RANGE_LABELS[range]}相对表现`,
      areaIndex: 0,
    })) showEmpty(styleEl, '暂无风格因子历史行情', '当前区间有效样本不足。');

    const energyEl = $('[data-energy]', visibleSection);
    if (energyEl && !multiLineChart(energyEl, relativePerformance(energyRaw, range), {
      name: `${RANGE_LABELS[range]}相对表现`,
      areaIndex: 0,
    })) showEmpty(energyEl, '暂无能源板块历史行情', '当前区间有效样本不足。');

    const creditEl = $('[data-credit]', visibleSection);
    if (creditEl && !multiLineChart(creditEl, creditView(credit.series, range), {
      unit: ' bp',
      digits: 0,
      name: 'IG / HY · 外连接',
    })) showEmpty(creditEl, '暂无信用利差走势', 'IG 与 HY 可用样本不足。');

    const creditChangeEl = $('[data-credit-change]', visibleSection);
    if (creditChangeEl && !changeBarChart(creditChangeEl, slicePoints(credit.hy_change_30d_series, range), {
      name: 'HY OAS 30 日变化',
    })) showEmpty(creditChangeEl, '暂无 HY 30 日变化', '可用基线或 HY 样本不足。');

    const goldPriceEl = $('[data-gold-price]', visibleSection);
    if (goldPriceEl && !multiLineChart(goldPriceEl, priceWithMAView(goldPricePoints, range, 200, 'GLD', '200DMA'), {
      unit: '', digits: 2, name: '美元', areaIndex: 0,
    })) showEmpty(goldPriceEl, '暂无 GLD 走势', '黄金代理历史行情暂不可用。');

    const goldRatioEl = $('[data-gold-ratio]', visibleSection);
    if (goldRatioEl && !multiLineChart(goldRatioEl, priceWithMAView(goldRatioSeries, range, 50, 'GLD / TLT', '50DMA'), {
      unit: '', digits: 3, name: '收盘比', areaIndex: 0,
    })) showEmpty(goldRatioEl, '暂无 GLD / TLT 比价', '共同交易日样本不足。');

    const goldMinersEl = $('[data-gold-miners-ratio]', visibleSection);
    if (goldMinersEl && !multiLineChart(goldMinersEl, pointsToLines(slicePoints(goldMinersPoints, range), 'GDX / GLD'), {
      unit: '', digits: 3, name: '共同交易日收盘比', areaIndex: 0,
    })) showEmpty(goldMinersEl, '暂无金矿股收盘比', 'GDX 或 GLD 共同交易日样本不足。');

    const brentEl = $('[data-brent]', visibleSection);
    if (brentEl && !multiLineChart(brentEl, oilView(brentPoints, wtiPoints, range), {
      unit: '', digits: 2, name: '美元 / 桶', areaIndex: 0,
    })) showEmpty(brentEl, '暂无原油数据', '布伦特与 WTI 历史样本不足。');

    const oilSpreadEl = $('[data-oil-spread]', visibleSection);
    if (oilSpreadEl && !multiLineChart(oilSpreadEl, pointsToLines(slicePoints(oilSpreadPoints, range), '布伦特 − WTI'), {
      unit: '', digits: 2, name: '美元 / 桶', areaIndex: 0, marks: [{ value: 0, label: '0' }],
    })) showEmpty(oilSpreadEl, '暂无原油价差', '布伦特与 WTI 共同交易日样本不足。');

    const copperMinersEl = $('[data-copper-miners-ratio]', visibleSection);
    if (copperMinersEl && !multiLineChart(copperMinersEl, pointsToLines(slicePoints(copperMinersPoints, range), 'COPX / CPER'), {
      unit: '', digits: 3, name: '共同交易日收盘比', areaIndex: 0,
    })) showEmpty(copperMinersEl, '暂无铜矿股收盘比', 'COPX 或 CPER 共同交易日样本不足。');

    renderBreadth(range);
    renderCorrelation(range);
  }

  async function loadBreadth(force = false) {
    if (breadthState === 'loading') return breadthPromise;
    if (breadthState === 'loaded' || (breadthState === 'failed' && !force)) return undefined;
    breadthState = 'loading';
    if (breadthTrendBox) breadthTrendBox.innerHTML = '<div class="signal-loading">正在计算宽度走势…</div>';
    breadthPromise = api.get('/api/signals/breadth', { signal, timeout: 180000 });
    try {
      const payload = await breadthPromise;
      if (!isActive()) return undefined;
      breadthPayload = payload || {};
      breadthState = 'loaded';
      renderBreadth(currentRange);
    } catch (error) {
      if (error?.name === 'AbortError') {
        breadthState = 'idle';
        return undefined;
      }
      if (!isActive()) return undefined;
      breadthState = 'failed';
      if (breadthTrendBox) {
        breadthTrendBox.innerHTML = ui.emptyState('宽度走势计算失败', error.message || '历史样本暂不可用。', retryButton('data-breadth-retry'));
      }
    } finally {
      breadthPromise = null;
    }
    return undefined;
  }

  async function loadCorrelation(force = false) {
    if (correlationState === 'loading') return correlationPromise;
    if (correlationState === 'loaded' || (correlationState === 'failed' && !force)) return undefined;
    correlationState = 'loading';
    if (correlationBox) correlationBox.innerHTML = '<div class="signal-loading">正在计算当前大市值股票样本相关性…</div>';
    correlationPromise = api.get('/api/signals/correlation', { signal, timeout: 180000 });
    try {
      const payload = await correlationPromise;
      if (!isActive()) return undefined;
      correlationPayload = payload || {};
      correlationState = 'loaded';
      renderCorrelation(currentRange);
    } catch (error) {
      if (error?.name === 'AbortError') {
        correlationState = 'idle';
        return undefined;
      }
      if (!isActive()) return undefined;
      correlationState = 'failed';
      if (correlationBox) {
        correlationBox.innerHTML = ui.emptyState('相关性计算失败', error.message || '历史样本暂不可用。', retryButton('data-correlation-retry'));
      }
    } finally {
      correlationPromise = null;
    }
    return undefined;
  }

  function renderCashflow() {
    if (!cashflowBox || !cashflowPayload) return;
    const payload = cashflowPayload;
    const items = [
      { name: '标普 500 头部样本', value: payload.sp500?.fcf_yield },
      { name: '纳指 100 头部样本', value: payload.ndx?.fcf_yield },
    ].filter((item) => isNum(item.value));
    if (!payload.sp500 && !payload.ndx) {
      cashflowBox.innerHTML = ui.emptyState('暂无自由现金流数据', '最近财年头部非金融样本暂不可用。');
      return;
    }
    cashflowBox.innerHTML = `
      <div class="cashflow-grid">
        ${groupCard('标普 500 头部样本', payload.sp500 || {})}
        ${groupCard('纳指 100 头部样本', payload.ndx || {})}
      </div>
      ${items.length ? '<div class="chart fcf-chart" data-fcf-yield></div>' : ui.emptyState('暂无可比 FCF 收益率', '有效自由现金流或市值样本不足。')}
      ${payload.note ? `<div class="signal-note">${esc(payload.note)}</div>` : ''}`;
    const fcfEl = $('[data-fcf-yield]', cashflowBox);
    if (fcfEl) charts.barListChart(fcfEl, items);
  }

  async function loadCashflow(force = false) {
    if (cashflowState === 'loading') return cashflowPromise;
    if (cashflowState === 'loaded' || (cashflowState === 'failed' && !force)) return undefined;
    cashflowState = 'loading';
    if (cashflowBox) cashflowBox.innerHTML = '<div class="signal-loading">正在读取最近财年头部非金融样本…</div>';
    cashflowPromise = api.get('/api/signals/cashflow', { signal, timeout: 300000 });
    try {
      const payload = await cashflowPromise;
      if (!isActive()) return undefined;
      cashflowPayload = payload || {};
      cashflowState = 'loaded';
      renderCashflow();
      requestAnimationFrame(() => charts.resizeAll());
    } catch (error) {
      if (error?.name === 'AbortError') {
        cashflowState = 'idle';
        return undefined;
      }
      if (!isActive() || !cashflowBox) return undefined;
      cashflowState = 'failed';
      cashflowBox.innerHTML = ui.emptyState('现金流读取失败', error.message || '最近财年样本暂不可用。', retryButton('data-cashflow-retry'));
    } finally {
      cashflowPromise = null;
    }
    return undefined;
  }

  bindSections(root, params.section, (key, panel) => {
    visibleSection = panel;
    $('.signal-range-bar', root).hidden = key === 'valuation' || key === 'vix';
    if (key === 'vix') {
      if (!vixSection) vixSection = mountVixSection(panel, latestVix);
      else vixSection.update(latestVix);
    } else {
      renderSnapshotCharts();
      renderRangeCharts(currentRange);
      if (key === 'breadth') loadBreadth();
    }
    charts.resizeAll();
  });

  $$('[data-range-switch] [data-range]', root).forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.range;
      if (!next || next === currentRange) return;
      currentRange = next;
      const [path, query] = location.hash.split('?');
      const search = new URLSearchParams(query);
      search.set('range', next);
      history.replaceState(null, '', path + '?' + search);
      $$('[data-range-switch] [data-range]', root).forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      renderRangeCharts(currentRange);
    });
  });

  correlationDetails?.addEventListener('toggle', () => {
    if (!correlationDetails.open) return;
    if (correlationState === 'idle') loadCorrelation();
    else if (correlationState === 'loaded') {
      renderCorrelation(currentRange);
      requestAnimationFrame(() => charts.resizeAll());
    }
  });

  cashflowDetails?.addEventListener('toggle', () => {
    if (!cashflowDetails.open) return;
    if (cashflowState === 'idle') loadCashflow();
    else if (cashflowState === 'loaded') {
      renderCashflow();
      requestAnimationFrame(() => charts.resizeAll());
    }
  });

  breadthTrendBox?.addEventListener('click', (event) => {
    if (event.target.closest('[data-breadth-retry]')) loadBreadth(true);
  });
  correlationBox?.addEventListener('click', (event) => {
    if (event.target.closest('[data-correlation-retry]')) loadCorrelation(true);
  });
  cashflowBox?.addEventListener('click', (event) => {
    if (event.target.closest('[data-cashflow-retry]')) loadCashflow(true);
  });

  let liveTimer = 0;
  let liveBusy = false;

  function paintLive(next, nextVix) {
    if (!next) return;
    const statusVix = nextVix || vixData;
    const asOfEl = $('[data-live="asof"]', root);
    if (asOfEl && next.as_of) asOfEl.innerHTML = asOfBadge(next.as_of);
    const statusEl = $('[data-live="market-status"]', root);
    if (statusEl) statusEl.innerHTML = marketStatusHtml(next, statusVix);
    const creditEl = $('[data-live="credit"]', root);
    if (creditEl) creditEl.innerHTML = creditHtml(next);
    const confirmEl = $('[data-live="confirmation"]', root);
    if (confirmEl) confirmEl.innerHTML = confirmationHtml(next, statusVix);
    if (nextVix) {
      latestVix = nextVix;
      if (visibleSection.dataset.section === 'vix') vixSection?.update(nextVix);
    }
  }

  async function refreshLive() {
    if (!isActive() || document.hidden || liveBusy) return;
    liveBusy = true;
    try {
      const [next, nextVix] = await Promise.all([
        api.get('/api/signals/overview', { signal, timeout: 45000 }),
        api.get('/api/volatility/overview', { signal, timeout: 30000 }).catch((error) => {
          if (error?.name === 'AbortError') throw error;
          return null;
        }),
      ]);
      if (!isActive() || document.hidden) return;
      paintLive(next, nextVix);
    } catch (error) {
      if (error?.name !== 'AbortError') console.info('live refresh skipped', error?.message || error);
    } finally {
      liveBusy = false;
    }
  }

  const stopLive = () => {
    if (liveTimer) {
      window.clearInterval(liveTimer);
      liveTimer = 0;
    }
  };
  const startLive = () => {
    if (liveTimer || !isActive()) return;
    liveTimer = window.setInterval(refreshLive, 60 * 1000);
  };
  const onVisibility = () => {
    if (document.hidden) {
      stopLive();
    } else {
      startLive();
      refreshLive();
    }
  };

  startLive();
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopLive();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
