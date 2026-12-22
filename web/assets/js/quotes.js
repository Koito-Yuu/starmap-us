import { api } from './api.js';
import { store } from './store.js';
import { esc, fmtPrice, fmtCompact, fmtPct, fmtNum, isNum, tone } from './utils.js';
import { icon, toast, starIcon } from './ui.js';

const macroList = ['SPY', 'QQQ', 'IWM', 'TLT', 'GLD', 'CPER', 'IBIT'];
const validCode = (s) => /^[A-Z][A-Z0-9.-]{0,11}$/.test(s);
const swatches = ['#424acb', '#067b7e', '#8647c7', '#a35226', '#275cd6', '#a53762', '#206883'];
const colors = { AAPL: '#1b1d22', MSFT: '#1376c8', NVDA: '#59850b', AMZN: '#b76200', META: '#275ef3', SPY: '#5942b4', TSLA: '#da293e', GOOGL: '#14836a', GLD: '#ae6b00', IBIT: '#d47700' };

export function mark(symbol) {
  const color = colors[symbol] || swatches[Array.from(symbol).reduce((n, c) => n + c.charCodeAt(0), 0) % swatches.length];
  return `<i class="symbol-mark" aria-hidden="true" style="--symbol-color:${color}">${esc(symbol.slice(0, 1))}</i>`;
}

function quoteTime(quote) {
  return quote.updated_at ? String(quote.updated_at).replace('T', ' ').slice(0, 16) : '';
}

function miniChart(bars) {
  const valid = bars.filter((p) => isNum(p.c));
  if (valid.length < 2) return '<div class="mini-empty">暂无历史走势</div>';
  const values = valid.map((p) => Number(p.c));
  const low = Math.min(...values), high = Math.max(...values);
  // Keep each observed run at its original position and close its fill separately.
  let line = '', area = '', startX;
  bars.forEach((bar, i) => {
    if (!isNum(bar.c)) return;
    const x = (284 * i / (bars.length - 1)).toFixed(2);
    const y = (84 - (bar.c - low) * 78 / (high - low || 1)).toFixed(2);
    const begin = !isNum(bars[i - 1]?.c);
    const segment = `${begin ? 'M' : 'L'}${x} ${y}`;
    if (begin) startX = x;
    line += segment;
    area += segment;
    if (!isNum(bars[i + 1]?.c)) area += `L${x} 92H${startX}Z`;
  });
  const delta = values[0] > 0 ? 100 * (values.at(-1) / values[0] - 1) : null;
  return `<div class="mini-trace ${tone(delta)}">
    <svg viewBox="0 0 284 92" preserveAspectRatio="none" role="img" aria-label="近三个月日线">
      <defs><linearGradient id="trace-fill" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stop-color="currentColor" stop-opacity=".18"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/>
      </linearGradient></defs>
      <path d="${area}" fill="url(#trace-fill)"/>
      <path d="${line}" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.5" fill="none" vector-effect="non-scaling-stroke"/>
    </svg>
    <div><span>近三个月 · ${esc(valid.at(-1).t)}</span>${fmtPct(delta)}</div>
  </div>`;
}

export function setupQuotes(navigate) {
  const panel = document.getElementById('quotes-panel');
  const toggle = document.getElementById('sidebar-collapse');
  const shade = document.getElementById('quotes-mask');
  const html = document.documentElement;
  const narrow = matchMedia('(max-width: 1199px)');
  let symbols = [];
  let selected = store.watchlist().find(validCode) || 'AAPL';
  let source = 'watch';
  let view = '';
  let request, traceRequest;
  let sort = '', reverse = false;
  let quotes = new Map();
  let loading = false;
  let traceCode = '';
  let trace = '';
  let latestRequest = 0;
  let mobileOpen = false;
  const select = (s) => panel.querySelector(s);
  toggle.innerHTML = icon('sidebar', 21);
  panel.innerHTML = `<div class="board-heading">
      <div role="group" aria-label="证券列表"><button data-list="watch" aria-pressed="true">自选表</button>
        <button data-list="macro" aria-pressed="false">跨资产</button></div>
      <button class="tool" data-board-add title="添加自选" aria-label="添加自选">${icon('plus', 20)}</button>
      <button class="tool" data-board-close title="收起行情侧栏" aria-label="收起行情侧栏">${icon('x', 18)}</button>
    </div>
    <form data-add-code hidden><input aria-label="股票代码" placeholder="输入股票或 ETF 代码" maxlength="12" autocomplete="off">
      <button type="submit" class="btn primary small">添加</button></form>
    <div class="board-columns">${[['symbol', '代码'], ['price', '最新价'], ['change', '涨跌'], ['change_pct', '涨跌幅']].map(([key,label]) =>
      `<button data-sort-quote="${key}" type="button">${label}</button>`).join('')}</div>
    <div class="board-table" role="group" aria-label="选择标的"></div>
    <a class="board-link" href="#/watchlist">自选研究 ${icon('arrowUpRight', 14)}</a>
    <div class="board-detail"></div>`;
  const input = select('input');
  const form = select('form');
  const table = select('.board-table');
  const detail = select('.board-detail');
  const updateLinks = () => {
    document.querySelectorAll('a[data-nav=chart]').forEach((a) => { a.href = '#/chart/' + encodeURIComponent(selected); });
  };
  function renderRows() {
    const prevFocus = table.contains(document.activeElement) && document.activeElement.dataset.pick;
    const rows = symbols.slice();
    if (sort) rows.sort((a, b) => {
      const left = sort === 'symbol' ? a : quotes.get(a)?.[sort];
      const right = sort === 'symbol' ? b : quotes.get(b)?.[sort];
      if (left == null || right == null) return (left == null) - (right == null);
      return (reverse ? -1 : 1) * (sort === 'symbol' ? left.localeCompare(right) : left - right);
    });
    table.innerHTML = rows.map((s) => {
      const q = quotes.get(s) || {};
      const change = isNum(q.change) ? (q.change > 0 ? '+' : '') + fmtNum(q.change, 2) : '—';
      return `<button type="button" class="board-row" data-pick="${esc(s)}" aria-pressed="${s === selected}"
        title="${esc(q.name || s)} · ${esc(quoteTime(q) || '暂无报价')}">
        <b>${mark(s)}<span>${esc(s)}</span></b><span>${fmtPrice(q.price)}</span>
        <span class="${tone(q.change)}">${change}</span><strong class="${tone(q.change_pct)}">${fmtPct(q.change_pct)}</strong>
      </button>`;
    }).join('') || '<p>点击上方加号添加第一只自选。</p>';
    if (prevFocus) Array.from(table.children).find((b) => b.dataset.pick === prevFocus)?.focus({ preventScroll: true });
  }
  function renderDetail() {
    const q = quotes.get(selected) || {};
    const watched = store.isWatched(selected);
    const href = q.is_etf ? '#/fund/' + selected : store.symbolPath(selected);
    const time = quoteTime(q);
    const range = isNum(q.high) && isNum(q.low) && isNum(q.price) && q.high > q.low
      ? Math.max(0, Math.min(100, 100 * (q.price - q.low) / (q.high - q.low))) : null;
    detail.innerHTML = `<div class="board-name">${mark(selected)}<div><b>${esc(selected)}</b>
      <small>${esc([q.name, q.exchange].filter(Boolean).join(' · ') || '美股')}</small></div>
      <button type="button" class="tool" data-board-star title="${watched ? '移出自选' : '加入自选'}" aria-label="${watched ? '移出自选' : '加入自选'}" aria-pressed="${watched}">${starIcon(watched, 19)}</button></div>
      <div class="board-price"><strong>${fmtPrice(q.price)}</strong> USD
        <span class="${tone(q.change_pct)}">${fmtPct(q.change_pct)}</span></div>
      <div class="board-time">${time ? esc(time) + ' · 延迟行情' : loading ? '更新行情中…' : '暂无最新报价'}</div>
      <div class="board-trace">${trace || '<div class="mini-empty">正在载入日线…</div>'}</div>
      <div class="board-actions"><a class="btn" href="${href}">${href.startsWith('#/fund') ? '基金档案' : '个股研究'}</a>
        <a class="btn" href="#/chart/${selected}">${icon('candles', 16)}专业图表</a></div>
      <div class="board-range"><small>日内区间</small><div><b>${fmtPrice(q.low)}</b><i>${range !== null ? `<em style="left:${range}%"></em>` : ''}</i><b>${fmtPrice(q.high)}</b></div></div>
      <dl>${[['开盘',fmtPrice(q.open)],['前收',fmtPrice(q.prev_close)],['成交量',fmtCompact(q.volume)],['总市值',fmtCompact(q.market_cap)],['市盈率',fmtNum(q.pe)],['52 周最高',fmtPrice(q.week52_high)]].map(([k,v]) =>
        `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  }
  async function loadTrace() {
    if (selected === traceCode || panel.hidden) return;
    traceRequest?.abort();
    const ctrl = new AbortController();
    traceRequest = ctrl;
    traceCode = selected;
    trace = '';
    renderDetail();
    try {
      const data = await api.get(`/api/stocks/${selected}/chart?range=3M`, { signal: ctrl.signal, timeout: 17000 });
      if (ctrl.signal.aborted) return;
      trace = miniChart(data.bars || []);
    } catch {
      if (ctrl.signal.aborted) return;
      trace = '<div class="mini-empty">暂无可用日线</div>';
    }
    select('.board-trace').innerHTML = trace;
  }
  async function refresh(force = true) {
    if (panel.hidden) return;
    symbols = source === 'watch' ? store.watchlist().filter(validCode).slice(0, 20) : macroList;
    const requested = [...new Set([...symbols, selected])];
    if (force) traceCode = '';
    loadTrace();
    loading = true;
    renderRows();
    renderDetail();
    request?.abort();
    const ctrl = new AbortController();
    request = ctrl;
    latestRequest = Date.now();
    try {
      const data = await api.get('/api/quotes?symbols=' + requested.join(','), { signal: ctrl.signal, timeout: 15000 });
      if (ctrl.signal.aborted) return;
      quotes = new Map(data.items.map((q) => [q.symbol, q]));
    } catch {
      if (ctrl.signal.aborted) return;
      quotes.clear();
    } finally {
      if (!ctrl.signal.aborted) {
        loading = false;
        renderRows();
        renderDetail();
      }
    }
  }
  function display(open) {
    mobileOpen = narrow.matches && open;
    html.classList.toggle('quotes-open', open);
    html.classList.toggle('quotes-modal', mobileOpen);
    shade.hidden = !mobileOpen;
    for (const el of document.querySelectorAll('.workspace-bar, #view-root, #dock')) el.inert = mobileOpen;
    if (mobileOpen) {
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
    } else {
      panel.removeAttribute('role');
      panel.removeAttribute('aria-modal');
    }
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = (open ? '收起' : '展开') + '行情侧栏 · Shift W';
    if (open) {
      refresh(false);
      if (mobileOpen) select('[data-board-close]').focus();
    }
  }
  function reset() {
    display(!narrow.matches && !store.sidebar().collapsed && !html.classList.contains('focus-mode'));
  }
  function togglePanel() {
    if (html.classList.contains('focus-mode')) return;
    if (!narrow.matches) store.setSidebarPref('collapsed', !panel.hidden);
    display(panel.hidden);
    if (panel.hidden) toggle.focus();
  }
  function highlightSelection() {
    for (const row of table.querySelectorAll('[data-pick]')) row.setAttribute('aria-pressed', String(row.dataset.pick === selected));
  }
  function pick(code, openChart = false) {
    selected = code;
    highlightSelection();
    updateLinks();
    if (openChart || view === 'chart') {
      if (mobileOpen) display(false);
      navigate('#/chart/' + selected);
    } else if (view === 'stock' && !quotes.get(selected)?.is_etf) {
      const section = new URLSearchParams(location.hash.split('?')[1]).get('section');
      navigate('#/stock/' + selected + (section ? '?section=' + encodeURIComponent(section) : ''));
    } else {
      loadTrace();
      renderDetail();
    }
  }
  select('.board-heading').onclick = (e) => {
    const button = e.target.closest('button');
    if (button?.dataset.list) {
      source = button.dataset.list;
      select('[data-list=watch]').setAttribute('aria-pressed', String(source === 'watch'));
      select('[data-list=macro]').setAttribute('aria-pressed', String(source === 'macro'));
      refresh(false);
    }
  };
  select('[data-board-add]').onclick = () => {
    form.hidden = !form.hidden;
    if (!form.hidden) input.focus();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const code = input.value.trim().toUpperCase();
    if (!validCode(code)) return toast('请输入有效的证券代码', 'warn');
    if (store.isWatched(code)) return toast('该标的已在自选中');
    if (store.watchlist().length >= 15) return toast('自选最多 15 只', 'warn');
    const submit = form.querySelector('button');
    submit.disabled = true;
    try {
      const { items } = await api.get('/api/quotes?symbols=' + code, { timeout: 13000 });
      if (!items.some((q) => q.symbol === code && isNum(q.price))) return toast('暂时查不到该代码，请核对后重试', 'warn');
      if (source !== 'watch') select('[data-list=watch]').click();
      store.addWatch(code);
      input.value = '';
      form.hidden = true;
      toast(`已添加 ${code}`);
    } catch { toast('行情服务暂不可用', 'warn'); }
    finally { submit.disabled = false; }
  };
  table.onclick = (e) => {
    const row = e.target.closest('[data-pick]');
    if (row) pick(row.dataset.pick, e.detail === 2);
  };
  table.onkeydown = (e) => {
    const row = e.target.closest('[data-pick]');
    if (e.key === 'Enter' && row) {
      e.preventDefault();
      pick(row.dataset.pick, true);
    } else if (['ArrowUp','ArrowDown'].includes(e.key) && row) {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
      if (next) { next.focus(); pick(next.dataset.pick); }
    }
  };
  select('.board-columns').onclick = (e) => {
    const button = e.target.closest('[data-sort-quote]');
    if (!button) return;
    const key = button.dataset.sortQuote;
    if (key === sort && !reverse) sort = '';
    else { reverse = key !== sort; sort = key; }
    for (const b of button.parentElement.children) b.dataset.order = b.dataset.sortQuote === sort ? reverse ? '↓' : '↑' : '';
    renderRows();
  };
  detail.onclick = (e) => {
    if (e.target.closest('[data-board-star]')) {
      if (!store.isWatched(selected) && store.watchlist().length >= 15) return toast('自选最多 15 只', 'warn');
      const added = store.toggleWatch(selected);
      toast(added ? '已加入自选' : '已移出自选');
    }
  };
  panel.addEventListener('click', (e) => { if (mobileOpen && e.target.closest('a')) display(false); });
  toggle.onclick = shade.onclick = select('[data-board-close]').onclick = togglePanel;
  narrow.addEventListener('change', reset);
  window.addEventListener('starmap:store', (e) => { if (e.detail?.type === 'watchlist') refresh(false); });
  window.addEventListener('storage', (e) => { if (e.key?.includes('watchlist')) refresh(false); });
  setInterval(() => {
    if (!document.hidden && Date.now() - latestRequest > 55000 && document.querySelector('#market-clock.is-open')) refresh();
  }, 60000);
  const focus = document.createElement('button');
  focus.className = 'leave-focus btn';
  focus.textContent = '退出专注  Esc';
  document.body.append(focus);
  const toggleFocus = () => { html.classList.toggle('focus-mode'); reset(); };
  focus.onclick = toggleFocus;
  document.addEventListener('click', (e) => { if (e.target.closest('[data-focus-mode]')) toggleFocus(); });
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || html.classList.contains('nav-open')) return;
    if (e.key === 'Escape') {
      if (!form.hidden && !panel.hidden) { form.hidden = true; return; }
      if (mobileOpen) togglePanel();
      else if (html.classList.contains('focus-mode') && !document.querySelector(
        '.studies-menu:not([hidden]), [data-draw]:not([data-draw=cursor])[aria-pressed=true]')) toggleFocus();
    }
    if (e.target.closest('input, textarea, select, [contenteditable]') || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key.toLowerCase() === 'w') togglePanel();
    if (e.key.toLowerCase() === 'f' && !mobileOpen) toggleFocus();
  });
  reset();
  return {
    symbol: () => selected,
    refresh,
    route(name, symbol) {
      if (view !== name && html.classList.contains('focus-mode')) toggleFocus();
      view = name;
      if (mobileOpen) display(false);
      const codeOnPage = validCode(symbol) ? symbol : '';
      if (codeOnPage && (codeOnPage !== traceCode || codeOnPage !== selected)) {
        selected = codeOnPage;
        if (!quotes.has(selected)) refresh(false);
        else { highlightSelection(); loadTrace(); renderDetail(); }
      }
      updateLinks();
    },
  };
}
