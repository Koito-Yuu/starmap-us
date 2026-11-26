import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { $, $$, esc, fmtNum, isNum, cssVar } from '../utils.js';
import { tableEmpty } from './common.js';

const RANGE_LABELS = {
  '6m': '近 6 月',
  '1y': '近 1 年',
  '3y': '近 3 年',
  '5y': '近 5 年',
};
const RANGE_POINTS = { '6m': 126, '1y': 252, '3y': 756, '5y': 1260 };

function pct(value, digits = 1) {
  return isNum(value) ? `${fmtNum(value, digits)}%` : '—';
}

function signedPct(value, digits = 1) {
  return isNum(value) ? `${Number(value) > 0 ? '+' : ''}${fmtNum(value, digits)}%` : '—';
}

function signedNum(value, digits = 2) {
  return isNum(value) ? `${Number(value) > 0 ? '+' : ''}${fmtNum(value, digits)}` : '—';
}

function vol(value, digits = 2) {
  return isNum(value) ? fmtNum(value, digits) : '—';
}

function kv(label, value, sub = '') {
  return `<div class="kv"><span>${esc(label)}</span><b>${value}</b>${sub ? `<em>${esc(sub)}</em>` : ''}</div>`;
}

function termStripHtml(term) {
  const current = term.current || [];
  const average = term.average || term.one_year_average || [];
  const merged = new Map();
  [...average, ...(term.one_month || []), ...current].forEach((item) => merged.set(termKey(item), item));
  const currentMap = new Map(current.map((item) => [termKey(item), item]));
  return [...merged.values()]
    .sort((left, right) => Number(left.days || 9999) - Number(right.days || 9999))
    .map((item) => {
      const latest = currentMap.get(termKey(item));
      return `<div><span>${esc(termLabel(item))}</span><b>${vol(latest?.value)}</b><em>${esc(latest?.as_of || '当前未知')}</em></div>`;
    })
    .join('');
}

function vixFactsHtml(spot, vvix) {
  return `
    ${kv('VIX 近 1 日 / 1 月', `${signedPct(spot.change_1d)} / ${signedPct(spot.change_1m)}`)}
    ${kv('VIX 1 年 / 5 年分位', `${pct(spot.percentile_1y)} / ${pct(spot.percentile_5y)}`)}
    ${kv('VVIX 近 1 月', signedPct(vvix.change_1m))}
    ${kv('VVIX 1 年分位', pct(vvix.percentile_1y))}`;
}

function termFactsHtml(term) {
  return `
    ${kv('当前价差', signedNum(term.spread), '波动率点')}
    ${kv('VIX3M / VIX', vol(term.ratio, 3), term.state === 'unknown' ? '期限状态未知' : '')}`;
}

function realizedFactsHtml(realized) {
  return `
    ${kv('21 日已实现', pct(realized.rv21))}
    ${kv('63 日已实现', pct(realized.rv63))}
    ${kv('当前 VRP 代理', signedNum(realized.vrp), '波动率点')}
    ${kv('VRP 1 年分位', pct(realized.vrp_percentile))}`;
}

function slice(points, range) {
  return (points || []).slice(-(RANGE_POINTS[range] || 252));
}

function tooltipBase(formatter) {
  return {
    trigger: 'axis',
    axisPointer: { type: 'line' },
    backgroundColor: cssVar('--chart-tooltip-bg', 'rgba(8, 14, 24, 0.97)'),
    borderColor: cssVar('--chart-tooltip-border', 'rgba(126, 160, 214, 0.26)'),
    borderWidth: 1,
    padding: [8, 11],
    textStyle: { color: cssVar('--text', '#e6edf7'), fontSize: 12 },
    formatter,
  };
}

function lineChart(el, points, series, { digits = 2, yMin, marks = [] } = {}) {
  if (!el || !points?.length || !series?.some((item) => points.some((point) => isNum(item.get(point))))) return null;
  const dates = points.map((point) => point.d);
  const colors = charts.palette();
  const markData = marks.filter((mark) => isNum(mark.value)).map((mark) => ({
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
    grid: { left: 8, right: 14, top: 30, bottom: 2, containLabel: true },
    legend: series.length > 1 ? {
      top: 0,
      left: 0,
      itemWidth: 8,
      itemHeight: 8,
      textStyle: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
    } : undefined,
    tooltip: tooltipBase((params) =>
      `${params?.[0]?.axisValueLabel || ''}<br/>${(params || [])
        .filter((item) => isNum(item.value))
        .map((item) => `${item.marker} ${esc(item.seriesName)}：${fmtNum(item.value, digits)}`)
        .join('<br/>')}`,
    ),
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
      scale: true,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    series: series.map((item, index) => ({
      name: item.name,
      type: 'line',
      data: points.map((point) => item.get(point)),
      showSymbol: false,
      connectNulls: false,
      smooth: false,
      lineStyle: {
        width: item.width || 1.6,
        color: item.color || colors[index % colors.length],
        type: item.dashed ? 'dashed' : 'solid',
      },
      itemStyle: { color: item.color || colors[index % colors.length] },
      areaStyle: item.area ? { color: item.color || colors[index % colors.length], opacity: 0.1 } : undefined,
      markLine: markData.length && index === 0 ? { silent: true, symbol: 'none', data: markData } : undefined,
    })),
  });
}

function termKey(item) {
  return isNum(item?.days) ? `days:${Number(item.days)}` : `name:${item?.name || 'unknown'}`;
}

function termLabel(item) {
  return item?.name || (isNum(item?.days) ? `${item.days} 日` : '期限未知');
}

function termChart(el, term) {
  const current = term.current || [];
  const prior = term.one_month || [];
  const average = term.average || term.one_year_average || [];
  const byKey = new Map();
  [...current, ...prior, ...average].forEach((item) => {
    const key = termKey(item);
    if (!byKey.has(key)) byKey.set(key, item);
  });
  const terms = [...byKey.values()].sort((left, right) => {
    if (!isNum(left.days)) return 1;
    if (!isNum(right.days)) return -1;
    return Number(left.days) - Number(right.days);
  });
  if (!el || !terms.length) return null;
  const colors = charts.palette();
  const definitions = [
    { name: '当前', points: current, color: colors[0], width: 2.2, symbol: 6 },
    { name: '1 个月前', points: prior, color: colors[1], dashed: true, symbol: 4 },
    { name: '近 1 年均值', points: average, color: colors[2], dashed: true, symbol: 4 },
  ].map((definition) => {
    const lookup = new Map(definition.points.map((item) => [termKey(item), item]));
    return { ...definition, aligned: terms.map((item) => lookup.get(termKey(item)) || null) };
  });
  if (!definitions.some((definition) => definition.aligned.some((item) => isNum(item?.value)))) return null;
  return charts.create(el, {
    animationDuration: 160,
    animationDurationUpdate: 160,
    grid: { left: 8, right: 14, top: 30, bottom: 2, containLabel: true },
    legend: {
      top: 0,
      left: 0,
      itemWidth: 8,
      itemHeight: 8,
      textStyle: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
    },
    tooltip: tooltipBase((params) => {
      const index = params?.[0]?.dataIndex;
      const rows = definitions.map((definition) => {
        const item = definition.aligned[index];
        const meta = [item?.as_of, isNum(item?.observations) ? `${item.observations} 个观测` : ''].filter(Boolean).join(' · ');
        return `${esc(definition.name)}：${vol(item?.value)}${meta ? `<br/><span class="chart-tooltip-meta">${esc(meta)}</span>` : ''}`;
      });
      return `${esc(termLabel(terms[index]))}<br/>${rows.join('<br/>')}`;
    }),
    xAxis: {
      type: 'category',
      data: terms.map(termLabel),
      boundaryGap: false,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
      axisLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10, formatter: (value) => fmtNum(value, 0) },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    series: definitions.map((item) => ({
      name: item.name,
      type: 'line',
      data: item.aligned.map((point) => (isNum(point?.value) ? Number(point.value) : null)),
      showSymbol: true,
      symbolSize: item.symbol,
      connectNulls: false,
      smooth: false,
      lineStyle: { width: item.width || 1.3, color: item.color, type: item.dashed ? 'dashed' : 'solid' },
      itemStyle: { color: item.color },
    })),
  });
}

function vrpChart(el, points) {
  if (!el || !points?.some((point) => isNum(point.vix) && isNum(point.rv))) return null;
  const dates = points.map((point) => point.d);
  const values = points.map((point) => {
    const value = isNum(point.vix) && isNum(point.rv) ? Number(point.vix) - Number(point.rv) : null;
    return {
      value,
      itemStyle: {
        color: value === null ? cssVar('--text-mute', '#7e9ab8') : value >= 0 ? cssVar('--up', '#34d399') : cssVar('--down', '#f65c6c'),
        opacity: 0.8,
      },
    };
  });
  return charts.create(el, {
    animationDuration: 160,
    animationDurationUpdate: 160,
    grid: { left: 8, right: 14, top: 26, bottom: 2, containLabel: true },
    tooltip: tooltipBase((params) => {
      const point = points[params?.[0]?.dataIndex];
      if (!point) return '';
      return `${params[0].axisValueLabel}<br/>VIX ${vol(point.vix)} · RV21 ${vol(point.rv)}<br/>VRP 代理 ${signedNum(isNum(point.vix) && isNum(point.rv) ? Number(point.vix) - Number(point.rv) : null)}`;
    }),
    xAxis: {
      type: 'category',
      data: dates,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10, hideOverlap: true, formatter: (value) => String(value).slice(5) },
      axisLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { color: cssVar('--text-mute', '#7e9ab8'), fontSize: 10 },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    series: [{
      name: 'VRP 代理',
      type: 'bar',
      data: values,
      barWidth: '60%',
      markLine: {
        silent: true,
        symbol: 'none',
        label: { show: false },
        data: [{ yAxis: 0, lineStyle: { color: cssVar('--text-mute', '#7e9ab8'), opacity: 0.4, width: 0.9 } }],
      },
    }],
  });
}

function episodesTable(episodes) {
  if (!episodes?.length) return tableEmpty(6, '近两年没有收盘价高于 20 的时段');
  return episodes.map((item) => `<tr>
    <td class="text-left">${esc(item.start)}</td>
    <td class="text-left">${esc(item.end || '进行中')}</td>
    <td>${item.days}</td>
    <td>${vol(item.peak)}</td>
    <td class="text-left">${esc(item.peak_date)}</td>
    <td class="${isNum(item.max_jump) ? (Number(item.max_jump) > 0 ? 'pos' : 'neg') : ''}">${signedPct(item.max_jump)}</td>
  </tr>`).join('');
}

export function mountVixSection(host, payload) {
  if (!host) return null;
  if (!payload?.available) {
    host.innerHTML = `
      <div class="signal-grid vix-grid">
        <section class="panel span-12">${ui.emptyState(payload?.loadError ? '波动率数据加载失败' : '暂无波动率数据', payload?.loadError || payload?.note || '波动率历史数据暂不可用。')}</section>
      </div>`;
    return null;
  }
  let spot = payload.spot || {};
  let term = payload.term || {};
  let vvix = payload.vvix || {};
  let realized = payload.realized || {};
  let series = payload.series || {};
  const episodes = payload.episodes || [];
  let range = '1y';
  let mode = 'vix';

  const rangeControl = `
    <div class="range-switch" data-vix-range aria-label="波动率图表区间">
      ${Object.entries(RANGE_LABELS).map(([value, label]) =>
        `<button type="button" data-range="${value}" aria-pressed="${value === range}" class="${value === range ? 'active' : ''}">${label}</button>`,
      ).join('')}
    </div>`;

  host.innerHTML = `
    <div class="signal-grid vix-grid">
      <section class="panel span-7">
        <div class="panel-head">
          <div class="panel-title"><span data-vix-main-label>VIX 走势</span> <span class="sub">VIX / VVIX 独立切换</span></div>
          <div class="panel-actions">${rangeControl}</div>
        </div>
        <div class="panel-body tight">
          <div class="vix-chart-toolbar">
            <div class="range-switch vix-mode-switch" data-vix-mode aria-label="波动率序列">
              <button type="button" data-mode="vix" class="active" aria-pressed="true">VIX</button>
              <button type="button" data-mode="vvix" aria-pressed="false">VVIX</button>
            </div>
            <span data-vix-quote>VIX ${vol(spot.value)} · VVIX ${vol(vvix.value)}</span>
            <span class="vix-quote-time" data-vix-quote-time>${esc(spot.as_of_label || '')}${spot.live ? ' · 延迟报价' : ''}</span>
          </div>
          <div class="chart vix-main-chart" data-vix-chart></div>
          <div class="signal-kv compact-kv" data-vix-kv>${vixFactsHtml(spot, vvix)}</div>
          <div class="signal-note" data-vix-main-note>${spot.live ? 'VIX 为 30 天恒定到期隐含波动率；最新点为延迟报价，历史为 CBOE 日收盘。' : 'VIX 为 30 天恒定到期隐含波动率，不是可交易价格。'}</div>
        </div>
      </section>

      <section class="panel span-5">
        <div class="panel-head"><div class="panel-title">期限结构 <span class="sub">当前 / 1 月前 / 1 年均值与 VIX3M − VIX</span></div></div>
        <div class="panel-body tight">
          <div class="chart term-chart" data-term-chart></div>
          <div class="term-strip" data-term-strip>${termStripHtml(term)}</div>
          <div class="chart-subhead">VIX3M − VIX <span>零轴下方为倒挂</span></div>
          <div class="chart term-spread-chart" data-spread-chart></div>
          <div class="signal-kv compact-kv" data-term-kv>${termFactsHtml(term)}</div>
        </div>
      </section>

      <section class="panel span-12">
        <div class="panel-head"><div class="panel-title">隐含与已实现波动 <span class="sub">VIX / RV21 与 VRP 代理小倍数图</span></div></div>
        <div class="panel-body tight">
          <div class="vix-realized-grid">
            <div><div class="chart-subhead">VIX / SPY RV21</div><div class="chart realized-chart" data-realized-chart></div></div>
            <div><div class="chart-subhead">VRP 代理 <span>VIX − RV21 · 零轴</span></div><div class="chart realized-chart" data-vrp-chart></div></div>
          </div>
          <div class="signal-kv compact-kv realized-facts" data-realized-kv>${realizedFactsHtml(realized)}</div>
          <div class="signal-note">${esc(realized.note || 'VRP 代理为 VIX 减 SPY 历史 21 日已实现波动率，并非严格的事前方差风险溢价。')}</div>
        </div>
      </section>

      <details class="panel signal-disclosure span-12 vix-episodes">
        <summary><span>VIX 抬升时段</span><small>近两年收盘价高于 20 · 最多 6 段</small></summary>
        <div class="signal-disclosure-body">
          <div class="table-wrap signal-table-scroll">
            <table class="data-table signal-table">
              <thead><tr><th class="text-left">起点</th><th class="text-left">终点</th><th>持续天数</th><th>峰值</th><th class="text-left">峰值日期</th><th>最大单日涨幅</th></tr></thead>
              <tbody>${episodesTable(episodes)}</tbody>
            </table>
          </div>
        </div>
      </details>
    </div>`;

  function showEmpty(el, title, detail = '波动率历史样本暂不可用。') {
    if (el) el.innerHTML = ui.emptyState(title, detail);
  }

  function render(nextRange) {
    const mainPoints = slice(mode === 'vix' ? series.vix : series.vvix, nextRange);
    const termPoints = slice(series.term, nextRange);
    const realizedPoints = slice(realized.series, nextRange);
    const colors = charts.palette();
    const mainEl = $('[data-vix-chart]', host);
    const mainDefinition = mode === 'vix'
      ? {
          name: 'VIX',
          get: (point) => point.v,
          color: colors[0],
          area: true,
        }
      : {
          name: 'VVIX',
          get: (point) => point.v,
          color: colors[3],
          area: true,
        };
    if (!lineChart(mainEl, mainPoints, [mainDefinition], {
      marks: mode === 'vix' ? [
        { value: 20, label: '20', color: cssVar('--gold', '#f0b35a') },
        { value: 30, label: '30', color: cssVar('--down', '#f65c6c') },
      ] : [],
    })) showEmpty(mainEl, mode === 'vix' ? '暂无 VIX 走势' : '暂无 VVIX 走势');

    const termEl = $('[data-term-chart]', host);
    if (!termChart(termEl, term)) showEmpty(termEl, '暂无期限结构', '当前、1 月前与 1 年均值均缺少有效观测。');

    const spreadEl = $('[data-spread-chart]', host);
    if (!lineChart(spreadEl, termPoints, [{ name: 'VIX3M - VIX', get: (point) => point.spread, color: colors[1], area: true }], {
      marks: [{ value: 0, label: '零轴' }],
    })) showEmpty(spreadEl, '暂无期限价差', 'VIX 与 VIX3M 共同交易日样本不足。');

    const realizedEl = $('[data-realized-chart]', host);
    if (!lineChart(realizedEl, realizedPoints, [
      { name: 'VIX', get: (point) => point.vix, color: colors[0] },
      { name: 'RV21', get: (point) => point.rv, color: colors[2], dashed: true },
    ])) showEmpty(realizedEl, '暂无 VIX / RV21', 'VIX 或 SPY 已实现波动率样本不足。');

    const vrpEl = $('[data-vrp-chart]', host);
    if (!vrpChart(vrpEl, realizedPoints)) showEmpty(vrpEl, '暂无 VRP 代理', 'VIX 或 SPY 已实现波动率样本不足。');
  }

  render(range);

  $$('[data-vix-range] button', host).forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.range;
      if (!next || next === range) return;
      range = next;
      $$('[data-vix-range] button', host).forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      render(range);
    });
  });

  $$('[data-vix-mode] button', host).forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.mode;
      if (!next || next === mode) return;
      mode = next;
      $$('[data-vix-mode] button', host).forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      const label = $('[data-vix-main-label]', host);
      const note = $('[data-vix-main-note]', host);
      if (label) label.textContent = mode === 'vix' ? 'VIX 走势' : 'VVIX 走势';
      if (note) note.textContent = mode === 'vix'
        ? 'VIX 为 30 天恒定到期隐含波动率，不是可交易价格。'
        : 'VVIX 衡量 VIX 的隐含波动率，与 VIX 使用相同独立区间。';
      render(range);
    });
  });

  function update(next) {
    if (!next?.available) return false;
    spot = next.spot || {};
    term = next.term || {};
    vvix = next.vvix || {};
    realized = next.realized || {};
    series = next.series || {};
    const quote = $('[data-vix-quote]', host);
    if (quote) quote.textContent = `VIX ${vol(spot.value)} · VVIX ${vol(vvix.value)}`;
    const time = $('[data-vix-quote-time]', host);
    if (time) time.textContent = `${spot.as_of_label || ''}${spot.live ? ' · 延迟报价' : ''}`;
    const facts = $('[data-vix-kv]', host);
    if (facts) facts.innerHTML = vixFactsHtml(spot, vvix);
    const strip = $('[data-term-strip]', host);
    if (strip) strip.innerHTML = termStripHtml(term);
    const termKv = $('[data-term-kv]', host);
    if (termKv) termKv.innerHTML = termFactsHtml(term);
    const realizedKv = $('[data-realized-kv]', host);
    if (realizedKv) realizedKv.innerHTML = realizedFactsHtml(realized);
    const note = $('[data-vix-main-note]', host);
    if (note) note.textContent = spot.live
      ? 'VIX 为 30 天恒定到期隐含波动率；最新点为延迟报价，历史为 CBOE 日收盘。'
      : 'VIX 为 30 天恒定到期隐含波动率，不是可交易价格。';
    render(range);
    return true;
  }

  return { update };
}
