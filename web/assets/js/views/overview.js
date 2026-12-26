import { segments, pressed } from './research.js';
import { api } from '../api.js';
import * as ui from '../ui.js';
import * as charts from '../charts.js';
import {
  $,
  $$,
  esc,
  fmtCompact,
  fmtDate,
  fmtInt,
  fmtNum,
  fmtPct,
  fmtPrice,
  isNum,
  tone,
} from '../utils.js';
import { asOfBadge, bindSections, newsList, viewHead } from './common.js';

export const meta = {
  title: '市场总览',
  eyebrow: 'MARKET PULSE / US',
};

function indexCards(data) {
  if (!data.indices?.length) {
    return `<div class="panel">${ui.emptyState('指数行情暂不可用', '公开行情接口暂未返回数据，请稍后刷新。')}</div>`;
  }
  return data.indices
    .map((item) => {
      const change = item.change_pct;
      const info = data.trend_details?.[item.symbol];
      const basis = { adjusted: '复权', forward_adjusted: '前复权', raw: '未复权' }[info?.basis];
      const description = info ? [info.symbol, info.source, basis, data.trend_dates.at(-1), info.stale ? '缓存' : ''].filter(Boolean).join(' · ') : '';
      return `
        <article class="index-card" data-index-card="${esc(item.symbol)}">
          <div class="index-head">
            <span class="index-name">${esc(item.name)}</span>
            <span class="idx-code">${esc(item.symbol)}</span>
          </div>
          <div class="index-price" data-index-price>${fmtNum(item.price, 2)}</div>
          <div class="index-meta">
            <span class="index-delta ${tone(change)}" data-index-delta>
              ${fmtPct(change)}
              <span class="dim">${item.change !== null && item.change !== undefined ? fmtNum(item.change, 2) : ''}</span>
            </span>
          </div>
          ${info ? `<a class="related-etf" href="#/chart/${encodeURIComponent(info.symbol)}" title="${esc(description)}">
            <span class="idx-spark" data-spark="${esc(item.symbol)}"></span>
            <small>${esc(info.symbol)}${info.stale ? ' · 缓存' : ''}</small></a>` : '<small class="no-spark">暂无走势</small>'}
        </article>`;
    })
    .join('');
}

function moverRows(items, kind) {
  const list = items || [];
  if (!list.length) {
    return ui.emptyState('暂无榜单数据', '全市场快照仍在刷新，请稍后重试。');
  }
  return list
    .map((item, index) => {
      const change = item.change_pct;
      const third = kind === 'active' ? `${fmtCompact(item.amount)}<small> 美元</small>` : fmtPct(change);
      return `
        <div class="mover-row" role="link" tabindex="0" data-symbol="${esc(item.symbol)}">
          <div class="mover-id">
            <span class="mover-rank">${String(index + 1).padStart(2, '0')}</span>
            <span class="mover-sym">${esc(item.symbol)}</span>
            <span class="mover-name">${esc(item.name || '')}</span>
          </div>
          <span class="mover-price">${fmtPrice(item.price)}</span>
          <span class="mover-chg ${kind === 'active' ? 'mover-amount' : tone(change)}">${third}</span>
        </div>`;
    })
    .join('');
}

const MACRO_ROUTE_MAP = {
  VIXCLS: '#/signals?section=vix',
  DGS10: '#/macro?section=rates',
  T10Y2Y: '#/macro?section=rates',
  FEDFUNDS: '#/macro?section=policy',
};

function breadthBlock(data) {
  const breadth = data.breadth || {};
  if (breadth.up_ratio === null || breadth.up_ratio === undefined || !breadth.sample) {
    return ui.emptyState('暂无市场宽度', '全市场涨跌统计暂不可用。');
  }
  const total = breadth.sample || 1;
  const advance = (breadth.advancers / total) * 100;
  const unchanged = (breadth.unchanged / total) * 100;
  const decline = (breadth.decliners / total) * 100;
  return `
    <div class="chart structure-gauge" data-breadth></div>
    <div class="breadth-stats">
      <div class="breadth-stat"><div class="b-val pos">${fmtInt(breadth.advancers)}</div><div class="b-label">上涨 · ${advance.toFixed(1)}%</div></div>
      <div class="breadth-stat"><div class="b-val flat">${fmtInt(breadth.unchanged)}</div><div class="b-label">平盘 · ${unchanged.toFixed(1)}%</div></div>
      <div class="breadth-stat"><div class="b-val neg">${fmtInt(breadth.decliners)}</div><div class="b-label">下跌 · ${decline.toFixed(1)}%</div></div>
    </div>
    <div class="breadth-split" role="img" aria-label="涨跌家数分布">
      <span class="adv" style="width:${advance}%"></span>
      <span class="unc" style="width:${unchanged}%"></span>
      <span class="dec" style="width:${decline}%"></span>
    </div>
    <dl class="breadth-summary">
      <div><dt>中位涨跌</dt><dd class="${tone(breadth.median_change)}">${fmtPct(breadth.median_change)}</dd></div>
      <div><dt>平均涨跌</dt><dd class="${tone(breadth.avg_change)}">${fmtPct(breadth.avg_change)}</dd></div>
      <div><dt>有效普通股</dt><dd>${fmtInt(breadth.sample)} 只</dd></div>
    </dl>`;
}

function sectorRows(sectors, metric = 'change_pct') {
  if (!sectors?.length) {
    return ui.emptyState('板块数据暂不可用', 'SPDR 行业 ETF 行情暂未返回。');
  }
  const sorted = [...sectors]
    .filter((item) => isNum(item[metric]) || isNum(item.change_pct))
    .sort((a, b) => (Number(b[metric] ?? -999) - Number(a[metric] ?? -999)));
  if (!sorted.length) {
    return ui.emptyState('暂无该周期板块数据', '所选周期暂无有效行业 ETF 收益。');
  }
  const maxAbs = Math.max(...sorted.map((item) => Math.abs(Number(item[metric]) || 0)), 0.5);
  const subMetric = metric === 'change_pct' ? 'chg_ytd' : 'change_pct';
  const subLabel = metric === 'change_pct' ? '年内' : '当日';
  return `
    <div class="sector-list sector-list--diverging">
      ${sorted
        .map((item) => {
          const val = item[metric];
          const numVal = Number(val) || 0;
          const halfPct = isNum(val) && numVal !== 0 ? Math.max(2, Math.min(50, (Math.abs(numVal) / maxAbs) * 50)) : 0;
          const barStyle = numVal >= 0 ? `left:50%;width:${halfPct}%` : `left:${50 - halfPct}%;width:${halfPct}%`;
          return `
            <div class="sector-row sector-row--wide" role="link" tabindex="0" data-symbol="${esc(item.symbol)}" title="查看 ${esc(item.etf_name || item.symbol)} 行情">
              <div class="sector-name"><b>${esc(item.name)}</b><small>${esc(item.symbol)}</small></div>
              <div class="sector-track sector-track--div"><i class="sector-zero"></i><div class="sector-fill ${numVal >= 0 ? 'pos' : 'neg'}" style="${barStyle}"></div></div>
              <div class="sector-pct ${tone(val)}">${fmtPct(val)}</div>
              <div class="sector-sub">${subLabel} <b class="${tone(item[subMetric])}">${fmtPct(item[subMetric])}</b></div>
            </div>`;
        })
        .join('')}
    </div>
    <div class="sector-foot">
      <span>领涨 <b class="pos">${esc(sorted[0]?.name || '—')}</b> (${fmtPct(sorted[0]?.[metric])})</span>
      <span>领跌 <b class="neg">${esc(sorted[sorted.length - 1]?.name || '—')}</b> (${fmtPct(sorted[sorted.length - 1]?.[metric])})</span>
    </div>`;
}

function macroMini(cards) {
  if (!cards?.length) {
    return ui.emptyState('宏观数据暂不可用', '公开宏观序列暂时没有返回数据。');
  }
  return `<div class="macro-mini-grid">${cards
    .map((item) => {
      const decimals = item.decimals ?? 2;
      const delta = item.delta;
      return `
        <button class="macro-mini" type="button" data-macro="${esc(item.id)}" style="text-align:left">
          <div class="m-head"><span class="m-label">${esc(item.label)}</span><time>${esc(item.as_of ? item.as_of.slice(5) : '—')}</time></div>
          <div class="m-value">${fmtNum(item.value, decimals)}<small>${esc(item.unit || '')}</small></div>
          <div class="m-delta">${esc(item.delta_label || '较前值')} <b class="${tone(delta)}">${delta !== null && delta !== undefined ? `${delta > 0 ? '+' : ''}${fmtNum(delta, decimals)}${item.unit || ''}` : '—'}</b></div>
        </button>`;
    })
    .join('')}</div>
    <div class="structure-links">
      <a href="#/macro">完整美国宏观研究（56 项指标与 FOMC）${ui.icon('chevronRight', 13)}</a>
      <a href="#/signals?section=breadth">深度市场宽度、风格与板块轮动 ${ui.icon('chevronRight', 13)}</a>
    </div>`;
}

function earningsRows(items) {
  if (!items?.length) {
    return ui.emptyState('暂无财报安排', '未来 7 天没有获取到重点财报日历。');
  }
  return `<div class="earn-list">${items
    .map(
      (item) => `
        <div class="earn-row" role="link" tabindex="0" data-symbol="${esc(item.symbol)}" title="${esc(`${item.symbol} · ${item.name || ''} · 市值 ${fmtCompact(item.market_cap)}`)}">
          <div class="earn-date">${esc(fmtDate(item.date, 'short'))}<span class="earn-time">${esc(item.time_label || '待定')}</span></div>
          <div class="earn-main">
            <div class="earn-sym">${esc(item.symbol)}</div>
            <div class="earn-name">${esc(item.name || '')}</div>
          </div>
          <div class="earn-eps">EPS 预期 ${fmtNum(item.eps_forecast, 2)}<span class="earn-time">市值 ${fmtCompact(item.market_cap)}</span></div>
        </div>`,
    )
    .join('')}</div>`;
}

export async function mount(root, params, ctx) {
  const { signal, isActive, navigate } = ctx;
  let data;
  try {
    data = await api.get('/api/market/overview', { signal, timeout: 120000 });
  } catch (error) {
    if (error?.name === 'AbortError') return undefined;
    root.innerHTML = `<section class="view"><div class="panel">${ui.errorPanel(error.message || '市场总览加载失败')}</div></section>`;
    ui.bindRetry(root, () => ctx.reload());
    return undefined;
  }
  if (!isActive()) return undefined;

  const actions = `<span data-overview-asof>${asOfBadge(data.as_of)}</span>
    <a class="btn primary" href="#/screener">${ui.icon('filter', 14)}智能选股</a>`;

  root.innerHTML = `
    <section class="view pulse">
      ${viewHead({ eyebrow: 'MARKET OVERVIEW', title: '市场总览', actions })}
      <div data-warnings>${ui.warnBanner(data.warnings || [])}</div>
      <div class="index-grid"></div>
      <div class="section-holder">
        <div class="section-tabs" data-sections role="group" aria-label="市场视图"></div>
        <div data-section="map" data-label="热力与异动">
          <div class="pulse-columns">
            <section class="panel">
              <div class="panel-head"><div class="panel-title">市值热力图
                <span class="sub" data-heat-caption></span></div>
                ${segments('市值排名范围', 'limit', [[50, '前 50'], [100, '前 100'], [180, '全部']], 100)}
              </div>
              <div class="panel-body tight">
                <div class="heat-legend" data-heat-legend aria-label="涨跌幅色阶图例"></div>
                <div class="chart heat-area" data-heatmap></div>
              </div>
            </section>
            <section class="panel">
              <div class="panel-head"><div class="panel-title">异动榜<span class="sub">市值 ≥ 10 亿美元</span></div>
                ${segments('异动类型', 'kind', [['gainers', '涨幅'], ['losers', '跌幅'], ['active', '成交额']], 'gainers')}
              </div>
              <div class="panel-body flush"><div class="mover-list" data-movers></div></div>
            </section>
          </div>
        </div>
        <div data-section="structure" data-label="宽度与行业">
          <div class="structure-grid">
            <section class="panel structure-card">
              <div class="panel-head">
                <div class="panel-title">主要宽基 ETF 相对走势 <span class="sub" data-trend-window></span></div>
                ${segments('走势观察窗口', 'etf-days', [[20, '20 日'], [40, '40 日'], [60, '全部']], 60)}
              </div>
              <div class="panel-body">
                <div class="etf-strip" data-etf-strip></div>
                <div class="chart structure-etf-chart" data-index-chart></div>
              </div>
            </section>
            <section class="panel structure-card">
              <div class="panel-head">
                <div class="panel-title">市场宽度 <span class="sub">全市场普通股涨跌分布</span></div>
                <a class="btn small ghost" href="#/signals?section=breadth">历史宽度</a>
              </div>
              <div class="panel-body" data-distribution></div>
            </section>
            <section class="panel structure-card overview-sectors">
              <div class="panel-head">
                <div class="panel-title">SPDR 11 大行业板块 <span class="sub">以零轴为中线对比强弱 · 点击查看 ETF 行情</span></div>
                ${segments('板块涨跌维度', 'sector-metric', [['change_pct', '当日'], ['chg_60d', '60 日'], ['chg_ytd', '年内']], 'change_pct')}
              </div>
              <div class="panel-body" data-sector-list></div>
            </section>
            <section class="panel structure-card">
              <div class="panel-head">
                <div class="panel-title">宏观与跨市场快照 <span class="sub">利率、波动率与资金成本锚</span></div>
                <a class="btn small ghost" href="#/macro">宏观研究</a>
              </div>
              <div class="panel-body" data-macro-snapshot></div>
            </section>
          </div>
        </div>
        <div data-section="news" data-label="财报与快讯">
          <div class="pulse-columns">
            <section class="panel">
              <div class="panel-head"><div class="panel-title">市场快讯 <span class="sub">公开资讯</span></div></div>
              <div class="panel-body" data-feed></div>
            </section>
            <section class="panel overview-earnings">
              <div class="panel-head"><div class="panel-title">财报日历 <span class="sub">未来 7 天 · 按市值排序</span></div></div>
              <div class="panel-body" data-earnings></div>
            </section>
          </div>
        </div>
      </div>
    </section>`;

  const heatmapEl = $('[data-heatmap]', root);
  let active;
  let limit = 100;
  let kind = 'gainers';
  let etfDays = 60;
  let sectorMetric = 'change_pct';

  function paintHeatLegend() {
    const el = $('[data-heat-legend]', root);
    if (!el) return;
    const { dark, neutral, up, down } = charts.heatScaleStops();
    const stops = [
      { label: '≤−3%', bg: down[3], fg: '#fff' },
      { label: '−2%', bg: down[2], fg: '#fff' },
      { label: '−1%', bg: down[1], fg: dark ? '#fff' : '#141a26' },
      { label: '−0.5%', bg: down[0], fg: dark ? '#fff' : '#141a26' },
      { label: '0%', bg: neutral, fg: dark ? '#e8ecf4' : '#1b2230' },
      { label: '+0.5%', bg: up[0], fg: dark ? '#fff' : '#141a26' },
      { label: '+1%', bg: up[1], fg: dark ? '#fff' : '#141a26' },
      { label: '+2%', bg: up[2], fg: '#fff' },
      { label: '≥+3%', bg: up[3], fg: '#fff' },
    ];
    el.innerHTML = `<span class="heat-legend-label">涨跌幅色阶</span><div class="heat-swatches">${stops
      .map((s) => `<span style="background:${s.bg};color:${s.fg}">${s.label}</span>`)
      .join('')}</div>`;
  }

  function paintHeatmap() {
    const items = (data.heatmap || []).filter((r) => isNum(r.market_cap) && isNum(r.change_pct))
      .sort((a, b) => b.market_cap - a.market_cap).slice(0, limit);
    $('[data-heat-caption]', root).textContent = `${items.length} 只 · 面积按市值加权 · 点击查看个股`;
    paintHeatLegend();
    charts.clear(heatmapEl);
    if (!items.length) heatmapEl.innerHTML = ui.emptyState('暂无热力图数据', '缺少有效市值和涨跌幅。');
    else charts.treemap(heatmapEl, items, { onSelect: (symbol) => navigate(symbol) });
  }

  function paintMovers() {
    $('[data-movers]', root).innerHTML = moverRows(data.movers?.[kind], kind);
  }

  function paintIndices() {
    $$('[data-spark]', root).forEach((el) => charts.clear(el));
    $('.index-grid', root).innerHTML = indexCards(data);
    $$('[data-spark]', root).forEach((el) => {
      const values = data.sparklines?.[el.dataset.spark];
      if (values?.length > 2) charts.sparkline(el, values, values.at(-1) >= values[0]);
    });
    $('[data-overview-asof]', root).innerHTML = asOfBadge(data.as_of);
    $('[data-warnings]', root).innerHTML = ui.warnBanner(data.warnings || []);
  }

  function paintEtfTrend() {
    const trend = $('[data-index-chart]', root);
    const strip = $('[data-etf-strip]', root);
    if (!trend) return;
    charts.clear(trend);
    const allDates = data.trend_dates || [];
    const sliceCount = Math.min(allDates.length, etfDays);
    const dates = allDates.slice(-sliceCount);
    const slicedSparks = Object.fromEntries(
      Object.entries(data.sparklines || {}).map(([k, arr]) => [k, Array.isArray(arr) ? arr.slice(-sliceCount) : []]),
    );
    const cached = Object.values(data.trend_details || {}).filter((row) => row.stale).map((row) => row.symbol);
    $('[data-trend-window]', root).textContent = dates.length
      ? `${dates[0]} — ${dates.at(-1)} · ${dates.length} 个共同交易日 · 起点 = 100${cached.length ? ' · 缓存 ' + cached.join('、') : ''}` : '';
    if (strip) {
      const colors = charts.palette();
      const entries = Object.entries(slicedSparks).filter(([k, vals]) => data.trend_details?.[k] && vals.length > 1);
      strip.innerHTML = entries.map(([k, vals], idx) => {
        const sym = data.trend_details[k].symbol;
        const first = Number(vals.find((v) => isNum(v) && Number(v) > 0) || vals[0]);
        const last = Number(vals.at(-1));
        const ret = first > 0 && isNum(last) ? ((last / first) - 1) * 100 : null;
        return `<button type="button" class="etf-pill" data-symbol="${esc(sym)}" title="查看 ${esc(sym)} 专业图表">
          <i style="background:${colors[idx % colors.length]}"></i>
          <span>${esc(sym)}</span>
          <b class="${tone(ret)}">${fmtPct(ret)}</b>
        </button>`;
      }).join('');
    }
    if (!charts.normalizedEtfChart(trend, slicedSparks, dates, data.trend_details, { showLegend: false })) {
      trend.innerHTML = ui.emptyState('暂无 ETF 走势', '等待有效日线和共同交易日。');
    }
  }

  function paintSectors() {
    const host = $('[data-sector-list]', root);
    if (host) host.innerHTML = sectorRows(data.sectors, sectorMetric);
  }

  function paintSection(key) {
    active = key;
    if (key === 'map') {
      paintHeatmap();
      paintMovers();
    } else if (key === 'structure') {
      paintEtfTrend();
      charts.clear($('[data-breadth]', root));
      $('[data-distribution]', root).innerHTML = breadthBlock(data);
      const gauge = $('[data-breadth]', root);
      if (gauge) charts.breadthGauge(gauge, data.breadth.up_ratio);
      paintSectors();
      $('[data-macro-snapshot]', root).innerHTML = macroMini(data.macro);
    } else {
      $('[data-earnings]', root).innerHTML = earningsRows(data.earnings);
      $('[data-feed]', root).innerHTML = newsList(data.news, { limit: 10 });
    }
  }
  paintIndices();
  bindSections(root, params.section, paintSection);
  $$('[data-limit]', root).forEach((button) => {
    button.onclick = () => { limit = Number(button.dataset.limit); pressed(button); paintHeatmap(); };
  });
  $$('[data-kind]', root).forEach((button) => {
    button.onclick = () => { kind = button.dataset.kind; pressed(button); paintMovers(); };
  });
  $$('[data-etf-days]', root).forEach((button) => {
    button.onclick = () => { etfDays = Number(button.dataset.etfDays); pressed(button); paintEtfTrend(); };
  });
  $$('[data-sector-metric]', root).forEach((button) => {
    button.onclick = () => { sectorMetric = button.dataset.sectorMetric; pressed(button); paintSectors(); };
  });
  const heatTimer = window.setInterval(async () => {
    if (document.hidden || !isActive()) return;
    try {
      const updated = await api.get('/api/market/overview', { signal, timeout: 45000 });
      if (!isActive()) return;
      data = updated;
      paintIndices();
      paintSection(active);
    } catch (error) {
      if (error?.name !== 'AbortError') console.info('overview refresh skipped', error?.message);
    }
  }, 60000);

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.target.closest('[data-symbol]')?.click();
  });
  root.addEventListener('click', (event) => {
    const macro = event.target.closest('[data-macro]');
    if (macro) {
      const id = macro.dataset.macro;
      navigate(MACRO_ROUTE_MAP[id] || `#/macro?series=${encodeURIComponent(id)}`);
      return;
    }
    const etfPill = event.target.closest('.etf-pill[data-symbol]');
    if (etfPill) {
      navigate(etfPill.dataset.symbol);
      return;
    }
    if (event.target.closest('button, a, input, select, form')) return;
    const target = event.target.closest('[data-symbol]');
    if (target?.dataset.symbol) navigate(target.dataset.symbol);
  });

  return () => window.clearInterval(heatTimer);
}
