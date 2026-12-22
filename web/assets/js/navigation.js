import { api } from './api.js';
import { store } from './store.js';
import { esc, icon } from './ui.js';
import { debounce } from './utils.js';

const sections = [
  ['市场研究', [
    ['brief', '跨资产晨报', 'grid', '晨报', 'brief'],
    ['overview', '市场总览', 'globe', '市场', 'overview'],
    ['signals', '市场信号', 'activity', '信号', 'signals vix'],
    ['macro', '宏观研究', 'layers', '', 'macro fomc cpi'],
  ]],
  ['深度专题', [
    ['capital', 'AI 资本开支', 'cpu', '', 'capex mag7'],
    ['liquidity', '流动性传导', 'link', '', 'liquidity 信用 美元 利差'],
  ]],
  ['投研工具', [
    ['watchlist', '自选研究', 'star', '自选', 'watchlist'],
    ['screener', '智能选股', 'filter', '', 'screener'],
    ['compare', '多股对比', 'compare', '', 'compare'],
    ['fund', '基金档案', 'wallet', '', 'fund'],
    ['portfolio', '组合回测', 'briefcase', '', 'portfolio'],
  ]],
];

const pages = sections.flatMap(([, items]) => items);
function link([name, label, glyph, short], compact = false) {
  return `<a data-nav="${name}" href="#/${name}" title="${label}" aria-label="${label}">
    ${icon(glyph, 19)}<span>${compact ? short : label}</span></a>`;
}

export function setupNav(navigate, resize) {
  const html = document.documentElement;
  const sidebar = document.getElementById('sidebar');
  const menu = document.getElementById('sidebar-collapse');
  const shell = document.querySelector('.shell');
  const mobile = matchMedia('(max-width: 960px)');
  const help = document.querySelector('.shortcut-dialog');
  document.getElementById('primary-nav').innerHTML = sections.map(([title, items]) =>
    `<div><h2>${title}</h2>${items.map((row) => link(row)).join('')}</div>`).join('');
  document.getElementById('dock').innerHTML = pages.filter((p) => p[3]).map((p) => link(p, true)).join('')
    + `<button id="more-nav" type="button" aria-controls="sidebar">${icon('sliders', 19)}更多</button>`;
  const more = document.getElementById('more-nav');
  const collapsed = (small) => {
    html.dataset.sidebar = small ? 'collapsed' : 'expanded';
    const expanded = mobile.matches ? shell.inert : !small;
    const label = expanded ? '收起侧栏' : '展开侧栏';
    menu.setAttribute('aria-expanded', String(expanded));
    menu.setAttribute('aria-label', label);
    menu.title = label;
    more.setAttribute('aria-expanded', String(shell.inert));
  };
  const drawer = (open) => {
    html.classList.toggle('nav-open', open);
    shell.inert = open;
    collapsed(store.sidebar().collapsed);
    if (open) (sidebar.querySelector('.active') || sidebar.querySelector('a')).focus();
  };
  drawer(false);
  menu.addEventListener('click', () => {
    if (mobile.matches) return drawer(true);
    const small = html.dataset.sidebar !== 'collapsed';
    collapsed(small);
    store.setSidebarPref('collapsed', small);
    resize();
  });
  more.onclick = () => drawer(true);
  document.getElementById('nav-mask').onclick = () => drawer(false);
  sidebar.addEventListener('click', (event) => {
    if (shell.inert && event.target.closest('a, button')) drawer(false);
  });
  document.getElementById('shortcuts').onclick = () => help.showModal();
  document.querySelector('.skip-link').onclick = (event) => {
    event.preventDefault();
    document.getElementById('view-root').focus();
  };
  mobile.addEventListener('change', () => drawer(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && shell.inert) {
      drawer(false);
      menu.focus();
    }
    if (event.key === '?' && !event.target.closest('input,textarea,select,[contenteditable]') &&
        !document.querySelector('dialog[open]')) help.showModal();
  });
  setupSearch(navigate);
  return (name) => {
    if (shell.inert) drawer(false);
    document.querySelectorAll('[data-nav]').forEach((el) => {
      const active = el.dataset.nav === name;
      el.classList.toggle('active', active);
      if (active) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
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
    go(target);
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
    if (document.querySelector('dialog[open]') || document.querySelector('.shell').inert) return;
    const editing = event.target.closest('input,select,textarea,[contenteditable]');
    if ((event.key === '/' && !editing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
      event.preventDefault();
      input.focus();
      input.select();
    }
  });
}
