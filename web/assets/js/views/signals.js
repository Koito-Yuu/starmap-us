import { api } from '../api.js';
import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { barPoint } from '../chart-style.js';
import { $, $$, esc, fmtNum, fmtSigned, tone, isNum, cssVar } from '../utils.js';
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
  return fmtSigned(value, digits, '%');
}

function signedNum(value, digits = 2) {
  return fmtSigned(value, digits);
}

function bp(value, digits = 0) {
  return isNum(value) ? `${fmtNum(value, digits)} bp` : '—';
}

function signedBp(value) {
  return fmtSigned(value, 0, ' bp');
}

function signedPp(value, digits = 1) {
  return fmtSigned(value, digits, ' pp');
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
        shortName: item.symbol,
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
      { name: maName, dashed: true, values: average.slice(start).map((point) => point.v) },
    ],
  };
}

// Use one calendar for both panels. A missing observation stays a gap.
function creditView(credit, range) {
  const spreads = new Map((credit.series || []).map((p) => [p.d, p]));
  const moves = new Map((credit.hy_change_30d_series || []).map((p) => [p.d, p.v]));
  const calendar = [...new Set([...spreads.keys(), ...moves.keys()])].sort();
  const dates = calendar.slice(rangeStart(calendar, range));
  return {
    dates,
    series: [
      { name: 'IG OAS', values: dates.map((d) => spreads.get(d)?.ig ?? null) },
      { name: 'HY OAS', values: dates.map((d) => spreads.get(d)?.hy ?? null) },
    ],
    changes: dates.map((d) => ({ d, v: moves.get(d) ?? null })),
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
      { name: 'WTI', color: cssVar('--plot-teal'), values: dates.map((day) => (isNum(wtiMap.get(day)) ? Number(wtiMap.get(day)) : null)) },
      { name: '布伦特 200DMA', color: cssVar('--plot-gold'), dashed: true, values: dates.map((day) => averageMap.get(day) ?? null) },
    ],
  };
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
        fontSize: 12,
        lineHeight: 17,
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
    grid: { left: 4, right: 48, top: 8, bottom: 2, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (params) => {
      const item = params?.[0];
      return item ? `${esc(item.name)}：${fmtNum(item.value, 1)}x` : '';
    } },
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
      data: list.map((item) => barPoint(item.pe, cssVar('--plot-blue'), true)),
      barWidth: 10,
      label: { show: true, position: 'right', formatter: (params) => `${fmtNum(params.value, 1)}x`, color: cssVar('--text-dim', '#a8bdd8'), fontSize: 12 },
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

  const creditColumn = (label, item, observations, rangeLabel, windowPct) => `
    <div class="credit-column">
      <header><h3>${label}</h3><time>${esc(item.as_of || '—')}</time></header>
      <strong>${bp(item.current_bp)}</strong>
      <dl>
        <div><dt>30 日变化</dt><dd>${signedBp(item.change_30d_bp)}</dd></div>
        <div><dt>90 日变化</dt><dd>${signedBp(item.change_90d_bp)}</dd></div>
        <div><dt>${esc(rangeLabel)}分位</dt><dd>${pct(windowPct)}</dd></div>
        <div><dt>有效观测</dt><dd>${integer(observations)}</dd></div>
      </dl>
    </div>`;

  function windowPercentile(values, current) {
    const clean = (values || []).filter(isNum).map(Number);
    if (clean.length < 5 || !isNum(current)) return null;
    const target = Number(current);
    return (clean.filter((v) => v <= target).length / clean.length) * 100;
  }

  function creditSnapshot(payload, range) {
    const c = payload?.credit || {};
    const view = creditView(c, range);
    const igVals = (view.series[0]?.values || []).filter(isNum).map(Number);
    const hyVals = (view.series[1]?.values || []).filter(isNum).map(Number);
    const hyIgVals = view.dates
      .map((_, i) => {
        const igV = view.series[0]?.values?.[i];
        const hyV = view.series[1]?.values?.[i];
        return isNum(igV) && isNum(hyV) ? Number(hyV) - Number(igV) : null;
      })
      .filter(isNum);
    return {
      view,
      igCount: igVals.length,
      hyCount: hyVals.length,
      igPct: windowPercentile(igVals, c.ig?.current_bp),
      hyPct: windowPercentile(hyVals, c.hy?.current_bp),
      hyIgPct: windowPercentile(hyIgVals, c.hy_ig?.current_bp),
      start: view.dates[0] || c.sample?.start || '—',
      end: view.dates.at(-1) || c.sample?.end || '—',
      obs: view.dates.length,
    };
  }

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
      <button type="button" data-jump="breadth"><span>SPY 相对 200DMA</span><b class="${valueClass(s.nextTrend)}">${signedPct(s.nextTrend)}</b><em>近 1 月 ${signedPct(s.nextSpx)}</em></button>
      <button type="button" data-jump="breadth"><span>上涨家数占比</span><b>${pct(s.nextBreadth.up_ratio)}</b><em>有效样本 ${integer(s.nextBreadth.change_sample)} 只</em></button>
      <button type="button" data-jump="breadth"><span>等权 − 市值加权</span><b class="${valueClass(s.nextLead)}">${signedPp(s.nextLead)}</b><em>RSP − SPY · 近 1 月</em></button>
      <button type="button" data-jump="vix"><span>VIX3M / VIX</span><b>${isNum(s.nextTerm.ratio) ? fmtNum(s.nextTerm.ratio, 3) : '—'}</b><em>期限价差 ${signedNum(s.nextTerm.spread)} 点</em></button>
      <button type="button" data-jump="risk"><span>高收益债利差</span><b>${bp(s.nextHy.current_bp)}</b><em>HY · 30 日 ${signedBp(s.nextHy.change_30d_bp)}</em></button>`;
  }

  function creditHtml(payload, range = currentRange) {
    const snap = creditSnapshot(payload, range);
    const rangeLabel = RANGE_LABELS[range] || '区间';
    const hyIg = payload?.credit?.hy_ig || {};
    const ratio = payload?.credit?.hy_ig_ratio;
    const decomp = isNum(hyIg.current_bp)
      ? `<div class="credit-column credit-column--spread">
          <header><h3>HY − IG 信用分层</h3><time>${esc(hyIg.as_of || '—')}</time></header>
          <strong>${bp(hyIg.current_bp)}</strong>
          <dl>
            <div><dt>30 日变化</dt><dd>${signedBp(hyIg.change_30d_bp)}</dd></div>
            <div><dt>90 日变化</dt><dd>${signedBp(hyIg.change_90d_bp)}</dd></div>
            <div><dt>${esc(rangeLabel)}分位</dt><dd>${pct(snap.hyIgPct)}</dd></div>
            <div><dt>HY / IG 倍数</dt><dd>${isNum(ratio) ? `${fmtNum(ratio, 2)}x` : '—'}</dd></div>
          </dl>
        </div>`
      : '';
    return `${creditColumn('投资级债 · IG', payload?.credit?.ig || {}, snap.igCount, rangeLabel, snap.igPct)}${creditColumn('高收益债 · HY', payload?.credit?.hy || {}, snap.hyCount, rangeLabel, snap.hyPct)}${decomp}`;
  }

  function creditSampleHtml(payload, range = currentRange) {
    const snap = creditSnapshot(payload, range);
    return `<span>${esc(RANGE_LABELS[range] || '区间')}样本起止</span><b>${esc(snap.start)} — ${esc(snap.end)}</b>
      <span>区间观测</span><b>${integer(snap.obs)} 个日期</b>`;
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
    <section class="view research-page signal-page">
      ${viewHead({
        eyebrow: 'SIGNAL LAB',
        title: '市场信号',
        actions: `<span data-live="asof">${asOfBadge(data.as_of)}</span>${briefLink}`,
      })}

      <div class="research-strip market-status-grid" data-live="market-status" role="group" aria-label="市场指标与关联专题">${marketStatusHtml(data, vixData)}</div>

      <div class="section-holder">
      <div class="section-tabs" data-sections role="group" aria-label="信号专题"></div>
      <div class="research-toolbar signal-range-bar">
        <p><strong>观察区间</strong><span>价格、利差与市场宽度联动</span></p>
        ${rangeControl}
      </div>

      <div data-section="risk" data-label="风险定价">
      <div class="signal-grid">
        <section class="panel span-8">
          <div class="panel-head"><div class="panel-title">信用利差 <span class="sub">投资级债与高收益债 · 期权调整利差（OAS）</span></div></div>
          <div class="panel-body tight">
            <div class="chart credit-primary-chart" data-credit></div>
            <div class="chart-subhead">HY OAS 30 日变化 <span>单位 bp</span></div>
            <div class="chart credit-change-chart" data-credit-change></div>
          </div>
        </section>
        <section class="panel span-4">
          <div class="panel-head"><div class="panel-title">利差快照 <span class="sub">分位与观测随区间联动 · 变化按自然日回溯</span></div></div>
          <div class="panel-body tight">
            <div class="credit-summary" data-live="credit">${creditHtml(data, currentRange)}</div>
            <div class="sample-foot" data-live="credit-sample">${creditSampleHtml(data, currentRange)}</div>
            ${credit.missing?.ig || credit.missing?.hy ? '<div class="signal-note">部分信用序列暂不可用，图表保留缺失日期且不跨缺口连线。</div>' : ''}
          </div>
        </section>
      </div>


      <div class="signal-grid risk-confirmation-grid">
        <section class="panel span-12 market-confirmation">
          <div class="panel-head"><div class="panel-title">市场确认 <span class="sub">信用、趋势、波动率与市场宽度</span></div></div>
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
              ${kv('上涨 / 下跌 / 平盘', `${integer(breadth.advancers)} / ${integer(breadth.decliners)} / ${integer(breadth.unchanged)}`, isNum(breadth.ad_ratio) ? `涨跌比 ${fmtNum(breadth.ad_ratio, 2)}` : '')}
              ${kv('中位涨跌', signedPct(breadth.median_change), '', valueClass(breadth.median_change))}
              ${kv('距 52 周高点 ≤5%', breadth.off_high_sample > 0 ? pct(breadth.within_5pct_high) : '—', breadth.off_high_sample > 0 ? `${integer(breadth.off_high_sample)} 个样本` : '当前快照未含 52 周高低')}
              ${kv('距 52 周低点 ≤10%', breadth.off_low_sample > 0 ? pct(breadth.within_10pct_low) : '—', breadth.off_low_sample > 0 ? `${integer(breadth.off_low_sample)} 个样本` : '当前快照未含 52 周高低')}
              ${kv('52 周新高 / 新低', breadth.off_high_sample > 0 || breadth.off_low_sample > 0 ? `${integer(breadth.new_highs)} / ${integer(breadth.new_lows)}` : '—', breadth.off_high_sample > 0 || breadth.off_low_sample > 0 ? (isNum(breadth.nh_nl_pct) ? `净值 ${fmtSigned(breadth.nh_nl_diff, 0)} · 占比 ${pct(breadth.nh_nl_pct)}` : '') : '当前快照未含 52 周高低')}
              ${kv('60 日中位涨跌', signedPct(breadth.median_chg_60d), `${integer(breadth.chg_60d_sample)} 个样本`, valueClass(breadth.median_chg_60d))}
              ${kv('60 日离散度 / IQR', `${isNum(dispersion.std_60d) ? pct(dispersion.std_60d, 1) : '—'} / ${isNum(dispersion.iqr_60d) ? pct(dispersion.iqr_60d, 1) : '—'}`, `P25 ${signedPct(dispersion.p25_60d)} / P75 ${signedPct(dispersion.p75_60d)}`)}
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
            <div class="signal-note">科技与通信 ${pct(concentration.tech_weight)} · 防御 ${pct(concentration.defensive_weight)} · 其他 ${pct(concentration.other_weight)} · 前十大 ${pct(concentration.top10_weight)}${isNum(concentration.hhi) ? ` · HHI ${fmtNum(concentration.hhi, 0)}` : ''}${isNum(concentration.effective_n) ? ` · 等效持股 ${fmtNum(concentration.effective_n, 1)} 只` : ''}</div>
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
              ${kv('市值加权 PE', pe(valuation.cap_weighted_pe), isNum(valuation.earnings_yield) ? `盈利收益率 E/P ${pct(valuation.earnings_yield, 2)}` : '仅计入有效正盈利样本')}
              ${kv('E/P − 实际利率', isNum(valuation.ey_minus_real10) ? signedPp(valuation.ey_minus_real10, 2) : '—', isNum(valuation.real_yield_10y) ? `DFII10 ${pct(valuation.real_yield_10y, 2)} · 事后代理` : '等待实际利率')}
              ${kv('正盈利覆盖率', pct(valuation.cap_weighted_pe_coverage), `${integer(valuation.positive_pe_sample ?? valuation.pe_sample)} 只有效样本`)}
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
              ${kv('COPX / CPER', isNum(commodities.copper_miners_ratio?.value) ? fmtNum(commodities.copper_miners_ratio.value, 3) : '—')}
              ${kv('金铜比 GLD / CPER', isNum(commodities.gold_copper_ratio?.value) ? fmtNum(commodities.gold_copper_ratio.value, 2) : '—', '避险 / 增长风向')}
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
    for (const row of sliced.series) {
      row.shortName = row.name.replace(/^站上 (\d+) 日均线$/, 'MA$1 以上')
        .replace('上涨家数占比（5 日）', '5 日上涨占比');
    }
    breadthTrendBox.innerHTML = '<div class="chart breadth-trend-chart" data-breadth-trend-chart></div>';
    const el = $('[data-breadth-trend-chart]', breadthTrendBox);
    if (!charts.observationLines(el, sliced, {
      unit: '%',
      digits: 0,
      yMin: 0,
      yMax: 100,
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
    if (!charts.observationLines(el, sliceMulti(raw, range), {
      unit: '',
      digits: 3,
      name: `滚动 ${integer(payload.window ?? 21)} 日`,
      areaIndex: 0,
      marks: [{ value: payload.median, label: `中位 ${fmtNum(payload.median, 3)}` }],
    })) showEmpty(el, '所选区间暂无相关性', '有效共同交易日不足。');
  }

  function renderRangeCharts(range) {
    const styleEl = $('[data-style-relative]', visibleSection);
    if (styleEl && !charts.observationLines(styleEl, relativePerformance(styleRaw, range), {
      name: `${RANGE_LABELS[range]}相对表现`,
    })) showEmpty(styleEl, '暂无风格因子历史行情', '当前区间有效样本不足。');

    const energyEl = $('[data-energy]', visibleSection);
    if (energyEl && !charts.observationLines(energyEl, relativePerformance(energyRaw, range), {
      name: `${RANGE_LABELS[range]}相对表现`,
    })) showEmpty(energyEl, '暂无能源板块历史行情', '当前区间有效样本不足。');

    const creditSummaryEl = $('[data-live="credit"]', root);
    if (creditSummaryEl) creditSummaryEl.innerHTML = creditHtml(data, range);
    const creditSampleEl = $('[data-live="credit-sample"]', root);
    if (creditSampleEl) creditSampleEl.innerHTML = creditSampleHtml(data, range);

    const creditEl = $('[data-credit]', visibleSection);
    const changeEl = $('[data-credit-change]', visibleSection);
    if (creditEl && changeEl) {
      const view = creditView(credit, range);
      const spread = charts.observationLines(creditEl, view, {
        unit: ' bp', digits: 0, name: '信用利差', sharedCalendar: true,
      });
      const change = charts.changeBars(changeEl, view.changes, {
        name: 'HY OAS 30 日变化', sharedCalendar: true,
      });
      if (!spread) showEmpty(creditEl, '暂无信用利差走势', 'IG 与 HY 可用样本不足。');
      if (!change) showEmpty(changeEl, '暂无 HY 30 日变化', '可用基线或 HY 样本不足。');
      if (spread && change) charts.linkAxes('credit', [spread, change]);
    }

    const goldPriceEl = $('[data-gold-price]', visibleSection);
    if (goldPriceEl && !charts.observationLines(goldPriceEl, priceWithMAView(goldPricePoints, range, 200, 'GLD', '200DMA'), {
      unit: '', digits: 2, name: '美元', areaIndex: 0,
    })) showEmpty(goldPriceEl, '暂无 GLD 走势', '黄金代理历史行情暂不可用。');

    const goldRatioEl = $('[data-gold-ratio]', visibleSection);
    if (goldRatioEl && !charts.observationLines(goldRatioEl, priceWithMAView(goldRatioSeries, range, 50, 'GLD / TLT', '50DMA'), {
      unit: '', digits: 3, name: '收盘比', areaIndex: 0,
    })) showEmpty(goldRatioEl, '暂无 GLD / TLT 比价', '共同交易日样本不足。');

    const goldMinersEl = $('[data-gold-miners-ratio]', visibleSection);
    if (goldMinersEl && !charts.observationLines(goldMinersEl, pointsToLines(slicePoints(goldMinersPoints, range), 'GDX / GLD'), {
      unit: '', digits: 3, name: '共同交易日收盘比', areaIndex: 0,
    })) showEmpty(goldMinersEl, '暂无金矿股收盘比', 'GDX 或 GLD 共同交易日样本不足。');

    const brentEl = $('[data-brent]', visibleSection);
    if (brentEl && !charts.observationLines(brentEl, oilView(brentPoints, wtiPoints, range), {
      unit: '', digits: 2, name: '美元 / 桶',
    })) showEmpty(brentEl, '暂无原油数据', '布伦特与 WTI 历史样本不足。');

    const oilSpreadEl = $('[data-oil-spread]', visibleSection);
    if (oilSpreadEl && !charts.observationLines(oilSpreadEl, pointsToLines(slicePoints(oilSpreadPoints, range), '布伦特 − WTI'), {
      unit: '', digits: 2, name: '美元 / 桶', areaIndex: 0, marks: [{ value: 0, label: '0' }],
    })) showEmpty(oilSpreadEl, '暂无原油价差', '布伦特与 WTI 共同交易日样本不足。');

    const copperMinersEl = $('[data-copper-miners-ratio]', visibleSection);
    if (copperMinersEl && !charts.observationLines(copperMinersEl, pointsToLines(slicePoints(copperMinersPoints, range), 'COPX / CPER'), {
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
    breadthPromise = api.get('/api/signals/breadth', { signal, timeout: 180000, force });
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
    correlationPromise = api.get('/api/signals/correlation', { signal, timeout: 180000, force });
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
    cashflowPromise = api.get('/api/signals/cashflow', { signal, timeout: 300000, force });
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

  $('.market-status-grid', root).addEventListener('click', (event) => {
    const jump = event.target.closest('[data-jump]')?.dataset.jump;
    if (!jump) return;
    const tab = $(`[data-section-key="${jump}"]`, root);
    tab.click();
    tab.focus({ preventScroll: true });
    if (matchMedia('(max-width: 760px)').matches) tab.parentElement.scrollIntoView({ block: 'start' });
  });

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
    if (statusEl) {
      const focused = [...statusEl.children].indexOf(document.activeElement);
      statusEl.innerHTML = marketStatusHtml(next, statusVix);
      if (focused >= 0) statusEl.children[focused]?.focus({ preventScroll: true });
    }
    const creditEl = $('[data-live="credit"]', root);
    if (creditEl) creditEl.innerHTML = creditHtml(next, currentRange);
    const creditSampleEl = $('[data-live="credit-sample"]', root);
    if (creditSampleEl) creditSampleEl.innerHTML = creditSampleHtml(next, currentRange);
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
