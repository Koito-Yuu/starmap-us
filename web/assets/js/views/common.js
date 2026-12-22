import { esc, fmtAsOf, fmtNewsTime, safeUrl } from '../utils.js';
import { emptyState, icon } from '../ui.js';

export const briefLink = '<a class="btn small" href="#/brief">跨资产晨报</a>';

export function viewHead({ title = '', sub = '', actions = '' }) {
  return `
    <div class="view-head">
      <div>
        <h2>${esc(title)}</h2>
        ${sub ? `<p class="sub">${esc(sub)}</p>` : ''}
      </div>
      ${actions ? `<div class="head-actions">${actions}</div>` : ''}
    </div>`;
}

export function asOfBadge(value, label = '数据截至') {
  return `<span class="as-of"><span class="dot"></span>${esc(label)} ${esc(fmtAsOf(value))}</span>`;
}

export function statCard({ label, value, sub = '', valueClass = '', extra = '' }) {
  return `
    <div class="stat-card">
      <div class="stat-label"><span>${esc(label)}</span></div>
      <div class="stat-value ${valueClass}">${value}</div>
      ${sub ? `<div class="stat-sub">${esc(sub)}</div>` : ''}
      ${extra}
    </div>`;
}

export function rangeSeg(active, ranges = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', 'MAX']) {
  return `<div class="seg" data-range-seg>${ranges
    .map((item) => `<button type="button" data-range="${item}" class="${item === active ? 'active' : ''}">${item}</button>`)
    .join('')}</div>`;
}

export function tableEmpty(colspan, message) {
  return `<tr><td class="empty-cell" colspan="${colspan}">${esc(message)}</td></tr>`;
}

export function newsList(items, { limit = 8, emptyTitle = '暂无相关资讯' } = {}) {
  const list = (items || []).slice(0, limit);
  if (!list.length) {
    return emptyState(emptyTitle, '公开数据源暂未返回相关新闻，稍后刷新再试。');
  }
  return `
    <div class="news-list">
      ${list
        .map((item) => {
          const url = safeUrl(item.url);
          const title = esc(item.title || '未命名资讯');
          const titleHtml = url
            ? `<a class="news-title" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${title}</a>`
            : `<span class="news-title">${title}</span>`;
          return `
            <article class="news-item">
              <div class="news-time">${esc(fmtNewsTime(item.date))}</div>
              <div class="news-main">
                ${titleHtml}
                ${item.summary ? `<p class="news-summary">${esc(item.summary)}</p>` : ''}
                <div class="news-meta">
                  <span class="src">${esc(item.media || '东方财富')}</span>
                  ${item.important ? `<span class="badge">重要</span>` : ''}
                  ${url ? `<span>${icon('external', 10)}</span>` : ''}
                </div>
              </div>
            </article>`;
        })
        .join('')}
    </div>`;
}

// Keep the selected section reachable when the quotes board or viewport changes size.
function centerTab(nav, tab) {
  nav.scrollLeft = Math.max(0, tab.offsetLeft - (nav.clientWidth - tab.offsetWidth) / 2);
}

const tabWidths = new ResizeObserver((entries) => {
  for (const { target: nav } of entries) {
    if (!nav.isConnected) {
      tabWidths.unobserve(nav);
      continue;
    }
    const tab = nav.querySelector('[aria-pressed="true"]');
    if (tab && nav.scrollWidth > nav.clientWidth) centerTab(nav, tab);
  }
});

// Persist the selected research section in the URL without remounting its page.
export function bindSections(root, initial, onSelect) {
  const panels = Array.from(root.querySelectorAll('.section-holder > [data-section]'));
  const nav = root.querySelector('[data-sections]');
  nav.innerHTML = panels.map((p) =>
    `<button type="button" data-section-key="${esc(p.dataset.section)}" aria-controls="section-${esc(p.dataset.section)}">${esc(p.dataset.label)}</button>`
  ).join('');
  const visited = new Set();
  const select = (key, clicked = false) => {
    const panel = panels.find((p) => p.dataset.section === key) || panels[0];
    for (const p of panels) {
      p.id = 'section-' + p.dataset.section;
      p.hidden = p !== panel;
    }
    for (const b of nav.children) {
      const active = b.dataset.sectionKey === panel.dataset.section;
      b.setAttribute('aria-pressed', String(active));
      if (active) centerTab(nav, b);
    }
    if (clicked) {
      const [path, query] = location.hash.split('?');
      const search = new URLSearchParams(query);
      search.set('section', panel.dataset.section);
      history.replaceState(null, '', path + '?' + search);
      const top = nav.parentElement.getBoundingClientRect().top;
      const bar = document.querySelector('.workspace-bar').offsetHeight;
      if (top < bar) window.scrollBy({ top: top - bar, behavior: 'instant' });
    }
    onSelect(panel.dataset.section, panel, !visited.has(panel));
    visited.add(panel);
  };
  nav.onclick = (event) => {
    const b = event.target.closest('[data-section-key]');
    if (b && b.getAttribute('aria-pressed') !== 'true') select(b.dataset.sectionKey, true);
  };
  select(initial);
  tabWidths.observe(nav);
}
