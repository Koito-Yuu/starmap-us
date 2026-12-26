import * as charts from '../charts.js';
import { icon, emptyState } from '../ui.js';
import { $, esc, fmtNum, fmtSigned, isNum, safeUrl } from '../utils.js';

export const instruments = {
  SPY: ['美股', 'trendUp', 'equity', '标普 500 ETF'],
  TLT: ['美债', 'bank', 'bonds', '20 年以上美债 ETF'],
  'USD/JPY': ['外汇', 'currency', 'fx', '美元兑日元'],
  GLD: ['黄金', 'gold', 'metal', '黄金 ETF'],
  IBIT: ['比特币', 'bitcoin', 'crypto', '比特币 ETF'],
};

export function value(n, unit = '', signed = false, digits = 2) {
  if (!isNum(n)) return '—';
  return `${signed ? fmtSigned(n, digits) : fmtNum(n, digits)}${esc(unit)}`;
}

export function link(url, text) {
  const href = safeUrl(url);
  return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)} ${icon('external', 12)}</a>` : esc(text);
}

export function title(glyph, text, extra = '') {
  return `<header class="desk-title"><h3>${icon(glyph, 18)}${esc(text)}</h3>${extra}</header>`;
}

export function segments(label, attr, pairs, active) {
  return `<div class="desk-switch" role="group" aria-label="${esc(label)}">${pairs.map(([key, name]) =>
    `<button type="button" data-${attr}="${key}" aria-pressed="${String(active) === String(key)}">${esc(name)}</button>`
  ).join('')}</div>`;
}

export function pressed(button) {
  for (const item of button.parentElement.children) item.setAttribute('aria-pressed', String(item === button));
}

export function chartOrEmpty(el, points, options) {
  if (points?.length > 1 && points.some((p) => isNum(p.v))) charts.macroLine(el, points, options);
  else el.innerHTML = emptyState('暂无可比数据', '等待更多共同日期的有效观测。');
}

export function sourceButton(data) {
  const n = data.missing.length + data.stale.length;
  return `<button type="button" data-sources class="btn">${icon('database')}数据口径${n ? `<b class="warning-ink">${n}</b>` : ''}</button>`;
}

function sources(data) {
  const status = (name) => data.missing.includes(name) ? '缺失' : data.stale.includes(name) ? '滞后' : '';
  return `<p class="reading">日频观测截至美东 ${esc(data.cutoff)}。16 时前排除当日数据，月度指标按共同参考月计算。相同日期的指标可能在不同时间发布。序列含最新修订，不能还原历史时点可见数据。</p>
    <p class="reading">ETF 使用行情源提供的收盘序列。adjusted 为复权，forward_adjusted 为前复权，raw 为未复权。USD/JPY 采用纽约午间汇率，上升表示美元相对日元升值。</p>
    <p class="reading">走势对比以共同首日为基准，相关矩阵使用相邻共同日期的简单收益率。风险指标采用样本标准差乘 √252，并在区间内从峰值向后计算最大回撤。单资产页保留自身完整观测日。</p>
    <div class="source-lines">${Object.entries(data.sources).map(([id, item]) =>
      `<div><b>${esc(id)}</b><span>${link(item.url, item.source || '暂无来源')}${item.basis ? ` · ${esc(item.basis)}` : ''}</span>
       <span>${esc(item.as_of || '—')} <em class="warning-ink">${status(id)}</em></span>
       <small>${({ d: '日频', w: '周频', m: '月频' })[item.frequency] || '—'} · ${esc(item.unit || '指数点')} · 采集 ${esc(item.fetched_at?.slice(0, 16).replace('T', ' ') || '—')} UTC</small></div>`).join('')}</div>
    <p class="reading">生成时间 ${esc(data.generated_at)} · UTC</p>`;
}

export function bindSheet(root, data) {
  const dialog = document.createElement('dialog');
  dialog.className = 'evidence';
  dialog.setAttribute('aria-labelledby', 'sheet-title');
  root.append(dialog);
  const cleanup = () => dialog.querySelectorAll('.chart').forEach(charts.clear);
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]') || event.target === dialog) dialog.close();
  });
  const open = (name, content) => {
    cleanup();
    dialog.innerHTML = `<div><header><h2 id="sheet-title">${esc(name)}</h2>
      <button class="tool" data-close type="button" aria-label="关闭" autofocus>${icon('x', 20)}</button></header>${content}</div>`;
    dialog.showModal();
    dialog.scrollTop = 0;
    return dialog;
  };
  $('[data-sources]', root).onclick = () => open('数据口径与来源', sources(data));
  return open;
}

export function macroRows(data) {
  const { cycle, liquidity, repo, funding, credit } = data;
  const highYield = credit.find((r) => r.name === 'HY');
  const positive = funding.sample ? `最近 ${funding.sample} 期有 ${funding.above} 期为正` : '暂无共同观测';
  const inflTag = cycle.anchor === 'core_pce' ? '核心 PCE' : '核心 CPI';
  const momentumTag = cycle.momentum?.label && cycle.momentum.label !== '动量样本不足' ? ` · ${cycle.momentum.label}` : '';
  const cycleIds = cycle.anchor === 'core_pce' ? ['CFNAIMA3', 'PCEPILFE'] : ['CFNAIMA3', 'CPILFESL'];
  const list = [
    ['宏观象限', cycle.as_of ? cycle.label : '—', cycle.current
      ? `CFNAI ${value(cycle.current.x)} · ${inflTag} ${value(cycle.current.y, '%')}${momentumTag}` : '暂无共同月份',
      cycle.as_of?.slice(0, 7), cycleIds, '#/macro?section=cycle'],
    ['净流动性', value(liquidity.change, ' B', true, 1), isNum(liquidity.change_13w)
      ? `4 期变化 · 13 期 ${value(liquidity.change_13w, ' B', true, 1)}` : '近 4 期变化 · 十亿美元', liquidity.as_of,
      ['WALCL', 'WDTGAL', 'RRPONTSYD'], '#/liquidity'],
    ['SOFR − IORB', value(funding.value, ' bp', true, 1), positive, funding.as_of,
      ['SOFR', 'IORB'], '#/liquidity'],
    ['隔夜正回购', value(repo?.v, ' B', false, 3), repo ? `纽约联储 · ${repo.sessions} 场合计` : '等待操作结果',
      repo?.d, ['隔夜回购'], '#/liquidity'],
    ['高收益债利差', value(highYield?.value, ' bp', false, 0), `近 5 期 ${value(highYield?.change, ' bp', true, 0)}${isNum(highYield?.percentile) ? ` · P${fmtNum(highYield.percentile, 0)}` : ''}`,
      highYield?.as_of, ['HY'], '#/signals?section=risk'],
  ];
  return `<div class="macro-rows">${list.map(([name, figure, note, date, ids, href]) =>
    `<a href="${href}"><span>${esc(name)}</span><b>${esc(figure)}</b><small>${esc(note)}</small>
      <time>${esc(date || '—')}${ids.some((key) => data.stale.includes(key)) ? ' · 旧' : ''}</time>${icon('chevronRight', 14)}</a>`).join('')}</div>`;
}
