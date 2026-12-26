import { api } from './api.js';
import { store } from './store.js';
import { esc, icon } from './ui.js';
import { debounce } from './utils.js';

const sections = [
  ['每日与市场', [
    ['brief', '跨资产晨报', 'grid', '晨报', 'brief 晨报 风险'],
    ['overview', '市场总览', 'globe', '市场', 'overview 指数 热力图'],
    ['signals', '市场信号', 'activity', '', 'signals vix 信用 宽度'],
    ['chart', '专业图表', 'candles', '图表', 'chart k线 画线 黄金分割'],
  ]],
  ['宏观与金融稳定', [
    ['macro', '宏观研究', 'layers', '', 'macro fomc cpi pce 泰勒规则'],
    ['stability', '金融稳定', 'radar', '', 'stability fsr 脆弱性 gar ofr ebp'],
    ['liquidity', '流动性传导', 'link', '', 'liquidity 信用 美元 利差'],
    ['capital', 'AI 资本开支', 'cpu', '', 'capex mag7 资本开支'],
  ]],
  ['个股与组合', [
    ['screener', '智能选股', 'filter', '', 'screener 选股'],
    ['watchlist', '自选研究', 'star', '自选', 'watchlist 自选'],
    ['compare', '多股对比', 'compare', '', 'compare 对比'],
    ['portfolio', '组合实验室', 'briefcase', '', 'portfolio 组合 回测 因子 压力测试'],
    ['fund', '基金档案', 'wallet', '', 'fund 基金 etf'],
  ]],
];

const pages = sections.flatMap(([, items]) => items);
function link([name, label, glyph, short], compact = false) {
  return `<a data-nav="${name}" href="#/${name}" title="${label}" aria-label="${label}">
    ${icon(glyph, 19)}<span>${compact ? short : label}</span></a>`;
}

export function setupNav(navigate) {
  const html = document.documentElement;
  const sidebar = document.getElementById('sidebar');
  const menu = document.getElementById('all-nav');
  const shell = document.querySelector('.shell');
  const help = document.querySelector('.shortcut-dialog');
  const mask = document.getElementById('nav-mask');
  menu.innerHTML = icon('menu', 21);
  document.getElementById('nav-close').innerHTML = icon('x', 21);
  document.getElementById('primary-nav').innerHTML = sections.map(([title, items]) =>
    `<div><h2>${title}</h2>${items.map((row) => link(row)).join('')}</div>`).join('');
  document.getElementById('dock').innerHTML = pages.filter((p) => p[3]).map((p) => link(p, true)).join('')
    + `<button id="more-nav" type="button" aria-controls="sidebar">${icon('grid', 19)}更多</button>`;
  const more = document.getElementById('more-nav');
  const top = document.getElementById('workspace-nav');
  const groups = [
    ['晨报', 'brief'],
    ['市场', 'overview', 'signals'],
    ['宏观', 'macro', 'stability', 'liquidity', 'capital'],
    ['图表', 'chart'],
    ['选股', 'screener', 'watchlist', 'compare'],
    ['组合', 'portfolio', 'fund'],
  ];
  top.innerHTML = groups.map(([title, key, ...items]) => items.length
    ? `<div class="menu-group"><button type="button" aria-expanded="false" aria-controls="drop-${key}">${title}${icon('chevronDown', 14)}</button>
      <div id="drop-${key}" hidden>${[key, ...items].map((name) => link(pages.find((p) => p[0] === name))).join('')}</div></div>`
    : `<a data-nav="${key}" href="#/${key}">${title}</a>`).join('');
  const closeMenus = (except = null) => {
    for (const button of top.querySelectorAll('button')) {
      if (button === except) continue;
      button.setAttribute('aria-expanded', 'false');
      button.nextElementSibling.hidden = true;
    }
  };
  top.onclick = (e) => {
    const button = e.target.closest('button');
    closeMenus(button);
    if (button) {
      const open = button.nextElementSibling.hidden;
      button.nextElementSibling.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }
  };
  document.addEventListener('pointerdown', (e) => { if (!top.contains(e.target)) closeMenus(); });
  top.onfocusout = (e) => { if (!top.contains(e.relatedTarget)) closeMenus(); };
  let opener = menu;
  const drawer = (open, trigger) => {
    if (trigger) opener = trigger;
    html.classList.toggle('nav-open', open);
    sidebar.hidden = mask.hidden = !open;
    shell.inert = open;
    for (const b of [menu, more]) b.setAttribute('aria-expanded', String(open));
    if (open) (sidebar.querySelector('.active') || sidebar.querySelector('a')).focus();
    else if (trigger !== menu) opener.focus({ preventScroll: true });
  };
  drawer(false, menu);
  menu.onclick = () => drawer(true, menu);
  more.onclick = () => drawer(true, more);
  mask.onclick = () => drawer(false);
  sidebar.onclick = (e) => { if (e.target.closest('a, button')) drawer(false); };
  document.getElementById('shortcuts').onclick = () => help.showModal();
  document.querySelector('.skip-link').onclick = (event) => {
    event.preventDefault();
    document.getElementById('view-root').focus();
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && shell.inert) return drawer(false);
    if (e.key === 'Escape' && top.querySelector('button[aria-expanded=true]')) {
      top.querySelector('button[aria-expanded=true]').focus();
      closeMenus();
      return;
    }
    if (e.key === '?' && !e.target.closest('input,textarea,select,[contenteditable]') &&
        !document.querySelector('dialog[open]')) help.showModal();
  });
  setupSearch(navigate);
  return (name, symbol) => {
    if (shell.inert) drawer(false);
    closeMenus();
    document.querySelectorAll('a[data-nav]').forEach((el) => {
      const active = el.dataset.nav === name;
      el.classList.toggle('active', active);
      if (active) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
      if (el.dataset.nav === 'chart' && symbol) el.href = '#/chart/' + encodeURIComponent(symbol);
    });
    for (const [i, [, ...keys]] of groups.entries()) top.children[i].classList.toggle('active', keys.includes(name));
    more.classList.toggle('active', !document.querySelector('#dock a.active'));
  };
}

function setupSearch(go) {
  const input = document.getElementById('global-search');
  const box = document.getElementById('search-wrap');
  const results = document.getElementById('search-results');
  let entries = [];
  let selected = 0;
  let controller;
  const close = () => {
    lookup.cancel();
    controller?.abort();
    entries = [];
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const choose = (index) => {
    const target = entries[index]?.target || input.value.trim().toUpperCase();
    if (!target) return;
    input.value = '';
    close();
    input.blur();
    if (!target.startsWith('#') && !/^[A-Z][A-Z0-9.-]{0,14}$/.test(target)) return;
    go(!target.startsWith('#') && document.documentElement.dataset.view === 'chart'
      ? '#/chart/' + encodeURIComponent(target) : target);
  };
  const paint = (rows, message = '') => {
    entries = rows;
    selected = 0;
    results.innerHTML = rows.map(({ title, subtitle, glyph }, i) =>
      `<div id="option-${i}" data-option="${i}" role="option" aria-selected="${i === 0}">
        ${icon(glyph, 17)}<strong>${esc(title)}</strong><span>${esc(subtitle)}</span>${icon('chevronRight', 14)}</div>`
    ).join('') + (message ? `<small>${esc(message)}</small>` : '');
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (rows.length) input.setAttribute('aria-activedescendant', 'option-0');
    else input.removeAttribute('aria-activedescendant');
  };
  const lookup = debounce(async (q, matches) => {
    const request = new AbortController();
    controller = request;
    try {
      const payload = await api.get(`/api/search?q=${encodeURIComponent(q)}&limit=7`, { signal: request.signal, timeout: 15000 });
      if (request.signal.aborted) return;
      const symbols = (payload.items || []).map((i) => ({
        title: i.symbol, subtitle: i.name, glyph: 'trendUp', target: i.symbol,
      }));
      paint([...matches, ...symbols], !matches.length && !symbols.length ? '未找到标的，按回车直接查询代码' : '');
    } catch {
      if (!request.signal.aborted) paint(matches, '证券搜索暂不可用，可直接输入代码并回车');
    }
  }, 220);
  function update() {
    close();
    const q = input.value.trim().toLowerCase();
    const matches = pages.filter(([key, label, , , tags]) => (key + label + tags).toLowerCase().includes(q))
      .map(([key, title, glyph]) => ({ title, glyph, subtitle: '研究页面', target: '#/' + key }));
    if (!q) {
      const favorites = store.watchlist().slice(0, 4).map((s) => ({ title: s, subtitle: '我的自选', target: s, glyph: 'star' }));
      paint([...matches.slice(0, 3), ...favorites]);
    } else {
      paint(matches, '正在查找标的…');
      lookup(q, matches);
    }
  }
  input.addEventListener('focus', update);
  input.addEventListener('input', update);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      close();
      input.blur();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(selected);
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && entries.length) {
      event.preventDefault();
      results.children[selected].setAttribute('aria-selected', 'false');
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length;
      const row = results.children[selected];
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    }
  });
  results.onpointerdown = (event) => event.preventDefault();
  results.onclick = (event) => {
    const row = event.target.closest('[data-option]');
    if (row) choose(Number(row.dataset.option));
  };
  input.addEventListener('blur', close);
  document.addEventListener('pointerdown', (event) => { if (!box.contains(event.target)) close(); });
  document.addEventListener('keydown', (event) => {
    if (document.querySelector('dialog[open]') || document.querySelector('.shell').inert || input.closest('[inert]')) return;
    const editing = event.target.closest('input,select,textarea,[contenteditable]');
    if ((event.key === '/' && !editing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
      event.preventDefault();
      if (document.documentElement.classList.contains('focus-mode')) document.querySelector('.leave-focus').click();
      input.focus();
      input.select();
    }
  });
}
