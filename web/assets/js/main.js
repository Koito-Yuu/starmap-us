import { api } from './api.js';
import { store } from './store.js';
import * as ui from './ui.js';
import * as charts from './charts.js';
import { debounce, fmtDate, nowET, todayCn } from './utils.js';
import { setupNav } from './navigation.js';
import { setupQuotes } from './quotes.js';
import * as chart from './views/chart.js';
import * as brief from './views/brief.js';
import { capital, liquidity } from './views/topics.js';
import * as overview from './views/overview.js';
import * as stock from './views/stock.js';
import * as screener from './views/screener.js';
import * as signals from './views/signals.js';
import * as watchlist from './views/watchlist.js';
import * as compare from './views/compare.js';
import * as portfolio from './views/portfolio.js';
import * as macro from './views/macro.js';
import * as stability from './views/stability.js';
import * as fund from './views/fund.js';

const routes = { chart, brief, capital, liquidity, overview, signals, stock, screener, watchlist, compare, portfolio, macro, stability, fund };
const root = document.getElementById('view-root');
const selectNav = setupNav(go);
const board = setupQuotes(go);

let currentCleanup = null;
let currentAbort = null;
let renderToken = 0;

function applyScheme(scheme) {
  document.documentElement.dataset.scheme = scheme;
  const label = document.getElementById('scheme-label');
  if (label) label.textContent = scheme === 'cn' ? '红涨绿跌' : '绿涨红跌';
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const button = document.getElementById('theme-toggle');
  if (button) {
    button.setAttribute('aria-pressed', String(theme === 'dark'));
    button.title = theme === 'dark' ? '切换为亮色模式' : '切换为暗色模式';
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b0e14' : '#f5f7fb');
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const query = new URLSearchParams(queryPart || '');
  const queryParams = Object.fromEntries(query.entries());
  if (parts[0] === 'chart') {
    const symbol = /^[A-Z][A-Z0-9.-]{0,14}$/i.test(parts[1] || '') ? parts[1].toUpperCase() : board.symbol();
    return { name: 'chart', params: { ...queryParams, query, symbol } };
  }
  if (parts[0] === 'stock' && parts[1]) {
    return {
      name: 'stock',
      params: { ...queryParams, query, symbol: decodeURIComponent(parts[1]).toUpperCase() },
    };
  }
  if (parts[0] === 'fund') {
    return {
      name: 'fund',
      params: { ...queryParams, query, ticker: parts[1] ? decodeURIComponent(parts[1]).toUpperCase() : '' },
    };
  }
  if (parts[0] === 'macro' && queryParams.tab === 'brief') return { name: 'brief', params: queryParams };
  if (Object.hasOwn(routes, parts[0])) return { name: parts[0], params: { ...queryParams, query } };
  return { name: 'brief', params: { ...queryParams, query } };
}

function go(symbolOrHash) {
  const target = String(symbolOrHash || '').startsWith('#') ? symbolOrHash : store.symbolPath(symbolOrHash);
  if (location.hash === target) {
    renderRoute();
    return;
  }
  location.hash = target;
}

function genericSkeleton() {
  return `
    <section class="view">
      <div class="skeleton">
        <div class="sk sk-line w25" style="height:10px"></div>
        <div class="sk sk-line w40" style="height:26px"></div>
        <div class="sk-grid sk-4" style="margin-top:14px">
          <div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div>
        </div>
        <div class="sk-grid sk-2">
          <div class="sk sk-panel"></div><div class="sk sk-panel"></div>
        </div>
      </div>
    </section>`;
}

async function renderRoute() {
  const token = ++renderToken;
  if (currentCleanup) {
    try {
      currentCleanup();
    } catch (error) {
      console.error(error);
    }
    currentCleanup = null;
  }
  if (currentAbort) currentAbort.abort();
  charts.disposeAll();

  const route = parseRoute();
  document.documentElement.dataset.view = route.name;
  const view = routes[route.name];
  const controller = new AbortController();
  currentAbort = controller;

  const meta = view.meta || {};
  const symbol = route.params.symbol || route.params.ticker || '';
  const title = symbol || meta.title || '星图';
  document.title = `${title} · 星图 STARMAP`;
  board.route(route.name, symbol);
  selectNav(route.name, board.symbol());

  const viewRoot = document.createElement('div');
  viewRoot.innerHTML = genericSkeleton();
  root.replaceChildren(viewRoot);
  window.scrollTo({ top: 0, behavior: 'instant' });

  try {
    const cleanup = await view.mount(viewRoot, route.params, {
      signal: controller.signal,
      isActive: () => token === renderToken,
      reload: () => renderRoute(),
      navigate: go,
    });
    if (token === renderToken) {
      currentCleanup = typeof cleanup === 'function' ? cleanup : null;
    } else if (typeof cleanup === 'function') {
      cleanup();
    }
  } catch (error) {
    if (error?.name === 'AbortError' || token !== renderToken) return;
    console.error(error);
    viewRoot.innerHTML = `<section class="view"><div class="panel">${ui.errorPanel(error?.message || '页面渲染失败')}</div></section>`;
    ui.bindRetry(viewRoot, renderRoute);
  }
}

function setupClock() {
  const clock = document.getElementById('market-clock');
  const timeEl = document.getElementById('clock-time');
  const stateEl = document.getElementById('clock-state');
  if (!clock || !timeEl || !stateEl) return;

  const tick = () => {
    timeEl.textContent = nowET();
  };
  tick();
  setInterval(tick, 1000);

  const sync = async () => {
    try {
      const status = await api.get('/api/market/status', { timeout: 10000 });
      clock.classList.toggle('is-open', status.state === 'open');
      clock.classList.toggle('is-closed', status.state !== 'open');
      stateEl.textContent = status.state === 'open' ? '盘中' : status.label || '休市';
      if (status.et_date) {
        clock.title = `美东 ${status.et_date} · ${status.label || ''}${status.next_open ? ` · 下次开盘 ${fmtDate(status.next_open, 'full')}` : ''}`;
      }
    } catch {
      clock.classList.remove('is-open');
      clock.classList.add('is-closed');
      stateEl.textContent = '离线';
    }
  };
  sync();
  setInterval(() => {
    if (!document.hidden) sync();
  }, 60000);
}

function setupControls() {
  applyScheme(store.scheme());
  applyTheme(store.theme());
  const themeButton = document.getElementById('theme-toggle');
  themeButton?.addEventListener('click', () => {
    const theme = store.toggleTheme();
    applyTheme(theme);
    ui.toast(theme === 'dark' ? '已切换为暗色模式' : '已切换为亮色模式', 'info', 1600);
    renderRoute();
  });

  const schemeButton = document.getElementById('scheme-toggle');
  schemeButton?.addEventListener('click', () => {
    const scheme = store.toggleScheme();
    applyScheme(scheme);
    ui.toast(scheme === 'cn' ? '已切换为红涨绿跌' : '已切换为绿涨红跌');
    renderRoute();
  });

  const refreshButton = document.getElementById('refresh-btn');
  refreshButton?.addEventListener('click', async () => {
    refreshButton.classList.add('is-spinning');
    api.clearCache();
    board.refresh();
    await renderRoute();
    setTimeout(() => refreshButton.classList.remove('is-spinning'), 500);
    ui.toast('已请求最新数据', 'info', 1800);
  });
}

window.addEventListener('hashchange', renderRoute);
window.addEventListener('resize', debounce(charts.resizeAll, 120));

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) charts.resizeAll();
});

setupControls();
setupClock();
renderRoute();

if (!location.hash) {
  const date = todayCn();
  document.documentElement.dataset.date = date;
}
