import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { tickLabel } from '../chart-style.js';
import { $, $$, esc, fmtNum, fmtSigned, isNum, cssVar } from '../utils.js';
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
  return fmtSigned(value, digits, '%');
}

function signedNum(value, digits = 2) {
  return fmtSigned(value, digits);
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
      const date = latest?.as_of;
      const stamp = date ? `<time datetime="${esc(date)}" title="${esc(date)}">${esc(date.slice(5, 10))}</time>` : '<span>—</span>';
      return `<div><span>${esc(termLabel(item))}</span><b>${vol(latest?.value)}</b>${stamp}</div>`;
    })
    .join('');
}

function vixFactsHtml(spot, vvix) {
  return `
    ${kv('VIX 近 1 日 / 1 月', `${signedPct(spot.change_1d)} / ${signedPct(spot.change_1m)}`)}
    ${kv('VIX 1 年 / 5 年分位', `${pct(spot.percentile_1y)} / ${pct(spot.percentile_5y)}`)}
    ${kv('VVIX / VIX 比值', vol(vvix.ratio_to_vix, 2), vvix.state ? `VVIX ${vvix.state}` : '')}
    ${kv('VVIX 1 年分位', pct(vvix.percentile_1y), `近 1 月 ${signedPct(vvix.change_1m)}`)}`;
}

function termFactsHtml(term) {
  const shortNote = term.short_inverted ? '短端倒挂' : '短端正常';
  return `
    ${kv('当前价差', signedNum(term.spread), isNum(term.front_slope_pct) ? `前段斜率 ${signedPct(term.front_slope_pct)}` : '波动率点')}
    ${kv('VIX3M / VIX', vol(term.ratio, 3), term.state === 'unknown' ? '期限状态未知' : `9D/30D ${vol(term.vix9d_ratio, 3)} · ${shortNote}`)}
    ${kv('VIX6M / VIX3M', vol(term.vix6m_vix3m_ratio, 3), isNum(term.spread_percentile) ? `价差分位 ${pct(term.spread_percentile)}` : '')}`;
}

function realizedFactsHtml(realized) {
  return `
    ${kv('10 / 21 日已实现', `${pct(realized.rv10)} / ${pct(realized.rv21)}`)}
    ${kv('63 日已实现', pct(realized.rv63))}
    ${kv('VRP 代理 / 比值', `${signedNum(realized.vrp)} / ${vol(realized.vrp_ratio, 2)}x`, 'VIX − RV21')}
    ${kv('VRP 1 年分位', pct(realized.vrp_percentile))}`;
}

function slice(points, range) {
  return (points || []).slice(-(RANGE_POINTS[range] || 252));
}

function lineChart(el, points, series, { digits = 2, yMin, marks = [] } = {}) {
  return charts.observationLines(el, {
    dates: points.map((p) => p.d),
    series: series.map((row) => ({ ...row, values: points.map(row.get) })),
  }, { unit: '', digits, yMin, marks, legendVisible: series.length > 1 });
}

function termKey(item) {
  return isNum(item?.days) ? `days:${Number(item.days)}` : `name:${item?.name || 'unknown'}`;
}

function termLabel(item) {
  return item?.name || (isNum(item?.days) ? `${item.days} 日` : '期限未知');
}

const TERM_HORIZON_OPTS = [
  ['one_week', '1 周前'],
  ['one_month', '1 月前'],
  ['three_month', '3 月前'],
  ['one_year_average', '1 年均值'],
];

function termChart(el, term, activeHorizons = new Set(['one_month', 'one_year_average'])) {
  const current = term.current || [];
  const snapshots = {
    one_week: term.one_week || [],
    one_month: term.one_month || [],
    three_month: term.three_month || [],
    one_year_average: term.average || term.one_year_average || [],
  };
  const byKey = new Map();
  [...current, ...Object.values(snapshots).flat()].forEach((item) => {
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
  const colorByKey = {
    one_week: colors[2],
    one_month: colors[1],
    three_month: colors[3],
    one_year_average: colors[4],
  };
  const definitions = [
    { key: 'current', name: '当前', points: current, color: colors[0], width: 2.15, symbol: 5.5, dashed: false },
    ...TERM_HORIZON_OPTS
      .filter(([key]) => activeHorizons.has(key))
      .map(([key, label]) => ({
        key,
        name: label,
        points: snapshots[key] || [],
        color: colorByKey[key] || colors[1],
        width: 1.4,
        dashed: true,
        symbol: 4,
      }))
      .filter((def) => def.points.some((p) => isNum(p?.value))),
  ].map((definition) => {
    const lookup = new Map(definition.points.map((item) => [termKey(item), item]));
    return { ...definition, aligned: terms.map((item) => lookup.get(termKey(item)) || null) };
  });
  if (!definitions.some((definition) => definition.aligned.some((item) => isNum(item?.value)))) return null;
  return charts.create(el, {
    grid: { left: 6, right: 22, top: 40, bottom: 5, containLabel: true },
    legend: { top: 0 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'line' }, formatter: (params) => {
      const index = params?.[0]?.dataIndex;
      const curItem = definitions[0]?.aligned?.[index];
      const curVal = isNum(curItem?.value) ? Number(curItem.value) : null;
      const rows = definitions.map((definition) => {
        const item = definition.aligned[index];
        const diff = definition.key !== 'current' && curVal != null && isNum(item?.value)
          ? ` (${signedNum(curVal - Number(item.value), 2)})`
          : '';
        const meta = [item?.as_of, isNum(item?.observations) ? `${item.observations} 个观测` : ''].filter(Boolean).join(' · ');
        return `<div>${esc(definition.name)}<b>${vol(item?.value)}${esc(diff)}</b></div>
          ${meta ? `<small>${esc(meta)}</small>` : ''}`;
      });
      return `<div class="plot-tip"><time>${esc(termLabel(terms[index]))}</time>${rows.join('')}</div>`;
    } },
    xAxis: {
      type: 'category',
      data: terms.map(termLabel),
      boundaryGap: false,
      axisLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { formatter: (value) => tickLabel(value) },
      splitLine: { lineStyle: { color: cssVar('--border', 'rgba(126,160,214,0.14)') } },
    },
    series: definitions.map((item) => ({
      name: item.name,
      type: 'line',
      data: item.aligned.map((point) => (isNum(point?.value) ? Number(point.value) : null)),
      showSymbol: true,
      symbol: 'circle',
      symbolSize: item.symbol,
      connectNulls: false,
      smooth: false,
      lineStyle: { width: item.width || 1.4, color: item.color, type: item.dashed ? [5, 4] : 'solid', opacity: item.dashed ? 0.88 : 1 },
      itemStyle: { color: item.color, borderColor: cssVar('--panel', '#ffffff'), borderWidth: 1.5 },
    })),
  });
}

function vrpChart(el, points) {
  const rows = points.map((p) => ({
    d: p.d, v: isNum(p.vix) && isNum(p.rv) ? Number(p.vix) - Number(p.rv) : null,
  }));
  return charts.changeBars(el, rows, {
    name: 'VRP 代理', unit: '', digits: 2,
    tooltipFormatter: (params) => {
      const index = params[0]?.dataIndex;
      const point = points[index];
      if (!point) return '';
      return `<div class="plot-tip"><time>${esc(point.d)}</time><div>VIX<b>${vol(point.vix)}</b></div>
        <div>RV21<b>${vol(point.rv)}</b></div><div>VRP 代理<b>${signedNum(rows[index].v)}</b></div></div>`;
    },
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
      <div class="research-toolbar">
        <p><strong>观察区间</strong><span>波动率独立设置</span></p>
      </div>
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
  const termHorizons = new Set(['one_month', 'one_year_average']);

  const termHorizonChips = `<div class="curve-horizon-chips vix-term-chips" data-vix-term-horizons role="group" aria-label="期限结构对比时点">
    ${TERM_HORIZON_OPTS.map(([key, label]) => {
      const on = termHorizons.has(key);
      return `<button type="button" data-term-horizon="${key}" class="curve-chip ${on ? 'active' : ''}" aria-pressed="${on}">${label}</button>`;
    }).join('')}
  </div>`;

  const rangeControl = `
    <div class="range-switch" data-vix-range aria-label="波动率图表区间">
      ${Object.entries(RANGE_LABELS).map(([value, label]) =>
        `<button type="button" data-range="${value}" aria-pressed="${value === range}" class="${value === range ? 'active' : ''}">${label}</button>`,
      ).join('')}
    </div>`;

  host.innerHTML = `
    <div class="research-toolbar">
      <p><strong>观察区间</strong><span>波动率独立设置</span></p>
      ${rangeControl}
    </div>
    <div class="signal-grid vix-grid">
      <section class="panel span-7">
        <div class="panel-head">
          <div class="panel-title"><span data-vix-main-label>VIX 走势</span> <span class="sub">VIX 与 VVIX · CBOE 日收盘</span></div>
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
        <div class="panel-head"><div class="panel-title">期限结构 <span class="sub">自由叠加 1 周 / 1 月 / 3 月前与 1 年均值</span></div></div>
        <div class="panel-body tight">
          ${termHorizonChips}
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
          color: colors[4],
          area: true,
        };
    if (!lineChart(mainEl, mainPoints, [mainDefinition], {
      marks: mode === 'vix' ? [
        { value: 20, label: '20', color: cssVar('--gold', '#f0b35a') },
        { value: 30, label: '30', color: cssVar('--down', '#f65c6c') },
      ] : [],
    })) showEmpty(mainEl, mode === 'vix' ? '暂无 VIX 走势' : '暂无 VVIX 走势');

    const termEl = $('[data-term-chart]', host);
    if (!termChart(termEl, term, termHorizons)) showEmpty(termEl, '暂无期限结构', '当前及所选对比时点均缺少有效观测。');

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

  $$('[data-term-horizon]', host).forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.termHorizon;
      if (!key) return;
      if (termHorizons.has(key)) termHorizons.delete(key);
      else termHorizons.add(key);
      const on = termHorizons.has(key);
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
      const termEl = $('[data-term-chart]', host);
      if (!termChart(termEl, term, termHorizons)) showEmpty(termEl, '暂无期限结构', '当前及所选对比时点均缺少有效观测。');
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
