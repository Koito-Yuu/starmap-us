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
import { asOfBadge, newsList, viewHead } from './common.js';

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
      const change = Number(item.change_pct);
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
          <div class="idx-spark" data-spark="${esc(item.symbol)}"></div>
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
        <div class="mover-row" data-symbol="${esc(item.symbol)}">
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
    <div class="chart" data-breadth style="height:132px;margin-top:-10px"></div>
    <div class="breadth-stats">
      <div class="breadth-stat"><div class="b-val pos">${fmtInt(breadth.advancers)}</div><div class="b-label">上涨</div></div>
      <div class="breadth-stat"><div class="b-val flat">${fmtInt(breadth.unchanged)}</div><div class="b-label">平盘</div></div>
      <div class="breadth-stat"><div class="b-val neg">${fmtInt(breadth.decliners)}</div><div class="b-label">下跌</div></div>
    </div>
    <div class="breadth-split">
      <span class="adv" style="width:${advance}%"></span>
      <span class="unc" style="width:${unchanged}%"></span>
      <span class="dec" style="width:${decline}%"></span>
    </div>
    <div class="breadth-legend">
      <span>上涨 ${advance.toFixed(1)}%</span>
      <span>中位涨跌 ${fmtPct(breadth.median_change)}</span>
      <span>下跌 ${decline.toFixed(1)}%</span>
    </div>
    <div class="sector-foot"><span>样本 ${fmtInt(breadth.sample)} 只普通股</span><span>上涨占比 ${fmtNum(breadth.up_ratio, 1)}%</span></div>`;
}

function sectorRows(sectors) {
  if (!sectors?.length) {
    return ui.emptyState('板块数据暂不可用', 'SPDR 行业 ETF 行情暂未返回。');
  }
  const maxAbs = Math.max(...sectors.map((item) => Math.abs(Number(item.change_pct) || 0)), 0.5);
  return `
    <div class="sector-list">
      ${sectors
        .map((item) => {
          const change = Number(item.change_pct) || 0;
          const width = Math.max(2, (Math.abs(change) / maxAbs) * 100);
          return `
            <div class="sector-row" data-symbol="${esc(item.symbol)}" title="查看 ${esc(item.etf_name || item.symbol)} 行情">
              <div class="sector-name">${esc(item.name)}<small>${esc(item.symbol)}</small></div>
              <div class="sector-track"><div class="sector-fill ${change >= 0 ? 'pos' : 'neg'}" style="width:${width}%"></div></div>
              <div class="sector-pct ${tone(change)}">${fmtPct(change)}</div>
            </div>`;
        })
        .join('')}
    </div>
    <div class="sector-foot"><span>领涨 ${esc(sectors[0]?.name || '—')}</span><span>领跌 ${esc(sectors[sectors.length - 1]?.name || '—')}</span></div>`;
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
          <div class="m-label">${esc(item.label)}</div>
          <div class="m-value">${fmtNum(item.value, decimals)}<small>${esc(item.unit || '')}</small></div>
          <div class="m-delta">${esc(item.delta_label || '较前值')} <b class="${tone(delta)}">${delta !== null && delta !== undefined ? `${delta > 0 ? '+' : ''}${fmtNum(delta, decimals)}${item.unit || ''}` : '—'}</b></div>
        </button>`;
    })
    .join('')}</div>`;
}

function earningsRows(items) {
  if (!items?.length) {
    return ui.emptyState('暂无财报安排', '未来 7 天没有获取到重点财报日历。');
  }
  return `<div class="earn-list">${items
    .map(
      (item) => `
        <div class="earn-row" data-symbol="${esc(item.symbol)}" title="${esc(`${item.symbol} · ${item.name || ''} · 市值 ${fmtCompact(item.market_cap)}`)}">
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

  const status = data.status || {};
  const universe = data.universe || {};
  const sparkLength = Math.max(
    0,
    ...Object.values(data.sparklines || {}).map((values) => (Array.isArray(values) ? values.length : 0)),
  );
  const warnings = ui.warnBanner(data.warnings || []);
  const actions = `
    <span data-overview-asof>${asOfBadge(data.as_of)}</span>
    <span class="pill ${status.state === 'open' ? 'positive' : 'neutral'}">${esc(status.label || '休市')}</span>
    <a class="btn small" href="#/screener">${ui.icon('filter', 13)}智能选股</a>`;

  root.innerHTML = `
    <section class="view">
      ${viewHead({
        eyebrow: 'MARKET PULSE / US',
        title: '市场总览',
        sub: '指数、全市场热力、资金异动、板块轮动与宏观环境，一屏掌握美股当日脉搏。',
        actions,
      })}
      ${warnings}

      <div class="index-grid">${indexCards(data)}</div>

      <div class="overview-grid">
        <div class="col-stack">
          <section class="panel">
            <div class="panel-head">
              <div class="panel-title">
                市场热力图
                <span class="sub">按市值加权 · 点击进入个股</span>
              </div>
              <div class="panel-actions">
                <span class="badge">${fmtInt(universe.sample || 0)} 只样本</span>
              </div>
            </div>
            <div class="panel-body tight">
              ${
                data.heatmap?.length
                  ? '<div class="chart" data-heatmap style="height:460px"></div>'
                  : ui.emptyState('暂无热力图数据', '全市场快照暂不可用，稍后刷新页面。')
              }
            </div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div class="panel-title">主要指数走势 <span class="sub">近 ${sparkLength || 60} 个交易日 · 归一化 = 100</span></div>
            </div>
            <div class="panel-body tight">
              ${
                sparkLength
                  ? '<div class="chart" data-index-chart style="height:268px"></div>'
                  : ui.emptyState('暂无指数走势', '指数分时与历史数据暂不可用。')
              }
            </div>
          </section>
        </div>

        <div class="col-stack col-side">
          <section class="panel">
            <div class="panel-head">
              <div class="panel-title">异动榜 <span class="sub">市值 ≥ 10 亿美元</span></div>
              <div class="tab-bar" data-movers-tabs>
                <button type="button" class="active" data-kind="gainers">涨幅</button>
                <button type="button" data-kind="losers">跌幅</button>
                <button type="button" data-kind="active">成交额</button>
              </div>
            </div>
            <div class="panel-body flush">
              <div class="mover-list" data-movers>${moverRows(data.movers?.gainers, 'gainers')}</div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div class="panel-title">市场宽度 <span class="sub">普通股涨跌分布</span></div>
            </div>
            <div class="panel-body">${breadthBlock(data)}</div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div class="panel-title">宏观快照 <span class="sub">公开宏观数据</span></div>
              <div class="panel-actions"><a class="btn small ghost" href="#/macro">宏观雷达</a></div>
            </div>
            <div class="panel-body">${macroMini(data.macro)}</div>
          </section>
        </div>
      </div>

      <div class="overview-lower-grid">
        <section class="panel overview-sectors">
          <div class="panel-head">
            <div class="panel-title">板块表现 <span class="sub">SPDR 行业 ETF</span></div>
            <div class="panel-actions"><a class="btn small ghost" href="#/screener">选股器</a></div>
          </div>
          <div class="panel-body">${sectorRows(data.sectors)}</div>
        </section>

        <section class="panel overview-earnings">
          <div class="panel-head">
            <div class="panel-title">财报日历 <span class="sub">未来 7 天 · 按市值排序</span></div>
            <div class="panel-actions"><span class="badge">${fmtInt((data.earnings || []).length)} 条</span></div>
          </div>
          <div class="panel-body">${earningsRows(data.earnings)}</div>
        </section>
      </div>

      <section class="panel section-gap">
        <div class="panel-head">
          <div class="panel-title">市场快讯 <span class="sub">公开资讯 · 持续更新</span></div>
          <div class="panel-actions"><span class="badge">实时滚动</span></div>
        </div>
        <div class="panel-body">${newsList(data.news, { limit: 10 })}</div>
      </section>
    </section>`;

  const heatmapEl = $('[data-heatmap]', root);
  const paintHeatmap = (items) => {
    if (!heatmapEl || !items?.length) return;
    charts.treemap(heatmapEl, items, { onSelect: (symbol) => navigate(symbol) });
  };
  paintHeatmap(data.heatmap);

  let heatToken = 0;
  function paintIndexQuotes(items) {
    (items || []).forEach((item) => {
      const card = root.querySelector(`[data-index-card="${item.symbol}"]`);
      if (!card) return;
      const change = Number(item.change_pct);
      const price = card.querySelector('[data-index-price]');
      if (price && isNum(item.price)) price.textContent = fmtNum(item.price, 2);
      const delta = card.querySelector('[data-index-delta]');
      if (delta && isNum(change)) {
        delta.className = `index-delta ${tone(change)}`;
        delta.innerHTML = `${fmtPct(change)} <span class="dim">${isNum(item.change) ? fmtNum(item.change, 2) : ''}</span>`;
      }
    });
  }

  async function refreshHeatmap() {
    if (!isActive() || document.hidden || !heatmapEl) return;
    const token = ++heatToken;
    try {
      const latest = await api.get('/api/market/overview', { signal, timeout: 60000 });
      if (!isActive() || token !== heatToken || !latest.heatmap?.length) return;
      paintHeatmap(latest.heatmap);
      paintIndexQuotes(latest.indices);
      if (latest.sparklines && Object.keys(latest.sparklines).length) {
        const trend = $('[data-index-chart]', root);
        if (trend) charts.normalizedIndexChart(trend, latest.sparklines);
        $$('[data-spark]', root).forEach((el) => {
          const values = latest.sparklines?.[el.dataset.spark];
          const index = (latest.indices || []).find((item) => item.symbol === el.dataset.spark);
          if (Array.isArray(values) && values.length > 2) {
            charts.sparkline(el, values, Number(index?.change_pct) >= 0);
          }
        });
      }
      const asOf = $('[data-overview-asof]', root);
      if (asOf) asOf.innerHTML = asOfBadge(latest.as_of);
    } catch (error) {
      if (error?.name !== 'AbortError') console.info('heatmap refresh skipped', error?.message || error);
    }
  }
  const heatTimer = window.setInterval(refreshHeatmap, 60 * 1000);
  const trendEl = $('[data-index-chart]', root);
  if (trendEl) charts.normalizedIndexChart(trendEl, data.sparklines);

  $$('[data-spark]', root).forEach((el) => {
    const symbol = el.dataset.spark;
    const index = (data.indices || []).find((item) => item.symbol === symbol);
    const values = data.sparklines?.[symbol];
    if (Array.isArray(values) && values.length > 2) {
      charts.sparkline(el, values, Number(index?.change_pct) >= 0);
    }
  });

  const breadthEl = $('[data-breadth]', root);
  if (breadthEl) charts.breadthGauge(breadthEl, data.breadth?.up_ratio);

  $$('[data-movers-tabs] button', root).forEach((button) => {
    button.addEventListener('click', () => {
      $$('[data-movers-tabs] button', root).forEach((item) => item.classList.toggle('active', item === button));
      const kind = button.dataset.kind;
      const list = $('[data-movers]', root);
      if (list) list.innerHTML = moverRows(data.movers?.[kind], kind);
    });
  });

  root.addEventListener('click', (event) => {
    const macro = event.target.closest('[data-macro]');
    if (macro) {
      navigate(`#/macro?series=${encodeURIComponent(macro.dataset.macro)}`);
      return;
    }
    if (event.target.closest('button, a, input, select, form')) return;
    const target = event.target.closest('[data-symbol]');
    if (target?.dataset.symbol) navigate(target.dataset.symbol);
  });

  return () => window.clearInterval(heatTimer);
}
