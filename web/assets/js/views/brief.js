import { api } from '../api.js';
import * as charts from '../charts.js';
import { icon, emptyState, loadingInline } from '../ui.js';
import { $, $$, esc, fmtNum, fmtPct, isNum, cssVar, tone } from '../utils.js';
import { bindSheet, chartOrEmpty, instruments, link, macroRows, pressed, segments, sourceButton, title, value } from './research.js';

export const meta = { title: '跨资产晨报' };
const periods = [[20, '20 期'], [60, '60 期'], [120, '120 期']];
const status = { alert: '已触发', normal: '未触发', stale: '滞后', insufficient: '样本不足' };
const condition = (met) => met == null ? '待核对' : met ? '满足' : '未满足';
const color = (id) => cssVar('--' + instruments[id][2]);
const assetPath = (id) => '#/brief?asset=' + encodeURIComponent(id);

// Observation, what would weaken it, and where to verify it.
const questions = [
  ['上涨是否集中在少数大市值股票？', '若等权回报追上指数且均线上方股票占比回升，集中度上升的解释会减弱。', '#/signals?section=breadth', '查看宽度与轮动'],
  ['波动率回落有没有得到信用市场确认？', '若高收益债与单 B 利差随后共同收窄，信用市场滞后的疑虑会减弱。', '#/liquidity', '比较各档信用利差'],
  ['科技股反弹是否伴随工业品走强？', 'CPER 持有铜期货，展期会影响表现。可再核对油价和矿业股，避免把单一品种当作总需求。', '#/signals?section=cross', '核对商品与矿业'],
  ['低评级债是否先于 BB 承压？', '若单 B 利差保持稳定，观察 CCC 样本结构变化。两档同时走阔时再检查市场整体信用压力。', '#/liquidity', '拆解信用分层'],
  ['日元升值是否伴随风险波动上行？', '利差或政策预期变化也可能推动日元升值。缺少仓位数据，无法确认套息平仓规模。', '#/liquidity', '查看美元变动分解'],
  ['比特币与黄金是否出现分化？', '只比较两只美股 ETF。周末行情、现货 ETF 成本与衍生品清算需另行核实。', '#/brief?asset=IBIT', '检查比特币 ETF 回撤'],
];

function tiles(assets, focus) {
  return `<nav class="asset-strip" aria-label="五类资产">${assets.map((item) => {
    const { id, as_of, change, stale } = item;
    const [name, glyph, hue, description] = instruments[id];
    const date = as_of ? as_of.slice(5) : '缺失';
    return `<a class="asset-card" href="${focus === id ? '#/brief' : assetPath(id)}" style="--key:var(--${hue})"
        title="${esc(description)} · ${esc(as_of || '暂无观测')} · 较上一期变化 · 近 40 期走势" ${focus === id ? 'aria-current="page"' : ''}>
      <div><i>${icon(glyph, 17)}</i><strong>${name}</strong><span>${id}</span></div>
      <div><b>${fmtNum(item.value)}</b><span class="asset-spark" data-spark="${id}"></span></div>
      <div><em class="${tone(change)}">${fmtPct(change)}</em><small class="${stale ? 'warning-ink' : ''}">${stale ? '滞后 · ' : ''}${date}</small></div>
    </a>`;
  }).join('')}</nav>`;
}

function calendar({ events, missing }) {
  const upcoming = new Map();
  for (const e of events) {
    if (!upcoming.has(e.date)) upcoming.set(e.date, []);
    upcoming.get(e.date).push(e);
  }
  const rows = Array.from(upcoming, ([date, list]) => {
    const count = list.filter((e) => e.cusip).length;
    const labels = [...list.filter((e) => !e.cusip).map((e) => e.name), count ? `美债拍卖 × ${count}` : ''].filter(Boolean);
    const eta = list[0].days;
    return `<details><summary><time>${date.slice(5)}</time><span>${esc(labels.join(' · '))}</span>
      <small>${eta === 0 ? '今日' : eta === 1 ? '明日' : eta + ' 天后'}</small></summary>
      ${list.map((e) => `<p>${link(e.url, e.name)} <small>${esc(e.time || '')} ${esc(e.cusip || '')}</small></p>`).join('')}</details>`;
  });
  return `<section class="panel calendar-list">${title('calendar', '事件日历', '<small>未来 14 天 · ET</small>')}
    ${rows.join('') || '<p class="reading">窗口内暂无已确认的日程。</p>'}
    ${missing.length ? `<p class="reading warning-ink">${esc(missing.join('、'))}日程待更新</p>` : ''}
    </section>`;
}

function lead(data) {
  const candidates = data.radar.filter((r) => isNum(r.z));
  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(b.status === 'alert') - Number(a.status === 'alert')
    || b.z * b.direction - a.z * a.direction);
  const top = candidates[0];
  const left = `${top.left} ${value(top.left_change, top.left_unit, true)}`;
  const right = `${top.right} ${value(top.right_change, top.right_unit, true)}`;
  let detail;
  if (top.status === 'alert') detail = '方向和偏离度均满足条件';
  else if (top.threshold_met && top.left === 'SPY' && top.left_change > top.right_change) detail = 'SPY 未创 20 期新高，宽度背离未触发';
  else if (top.threshold_met) detail = '偏离度越线，方向条件未满足';
  else if (top.condition_met) detail = '方向符合，偏离度未达到阈值';
  else detail = '两项条件均未满足';
  return { row: top, text: `截至 ${top.as_of.slice(5)} 的 5 期内，${left}，${right}。${detail}。` };
}

function highlight(data) {
  const focus = lead(data);
  if (!focus) return '';
  return `<button class="brief-lead" type="button" data-pair="${data.radar.indexOf(focus.row)}" aria-haspopup="dialog">
    <b>${icon('activity', 16)} ${esc(focus.row.name)}</b>
    <span>${esc(focus.text)}</span><small>查看证据 ${icon('chevronRight', 14)}</small></button>`;
}

function radar(data) {
  const active = data.radar.filter((item) => item.status === 'alert').length;
  const available = data.radar.filter((item) => isNum(item.z)).length;
  const count = available ? `${active} 组触发` : '暂停评估';
  return `<section class="panel monitor">${title('radar', '背离监测', `<span class="hit-count ${active ? 'hot' : ''}">${count}</span>`)}
    <div class="watch-rows">${data.radar.map((r, index) => {
      const partial = r.status === 'normal' && r.threshold_met;
      const ink = r.status === 'alert' ? 'hot' : partial ? 'watch' : '';
      const pct = Math.min(50, Math.abs(r.z || 0) * 50 / 3);
      return `<button type="button" class="pair-row ${ink}" data-pair="${index}" aria-haspopup="dialog">
        <span>${esc(r.name)}<small>${esc(r.left)} · ${esc(r.right)}</small></span>
        <i class="sigma-track" aria-hidden="true"><i style="width:${pct}%;${r.z < 0 ? 'right' : 'left'}:50%"></i></i>
        <b>${value(r.z, 'σ', true)}</b><em>${partial ? '仅越线' : status[r.status]}</em>${icon('chevronRight', 14)}
      </button>`;
    }).join('')}</div>
    <footer>${available}/6 组可评估 <span>方向条件 + ${data.threshold}σ 阈值</span></footer>
  </section>`;
}

function evidence(open, data, index) {
  const row = data.radar[index];
  const [question, check, href, name] = questions[index];
  const sign = row.direction > 0 ? '≥ +' : '≤ −';
  const valid = isNum(row.z);
  const reason = row.status === 'stale' ? '共同观测距今超过 7 天或使用旧缓存，本次暂停评估。'
    : !valid ? '需要 66 个连续共同观测，且基准标准差须大于零。' :
      `当期 ${value(row.history.at(-1)?.v, row.unit, true)}，此前 ${data.baseline} 期均值 ${value(row.mean, row.unit)}，样本标准差 ${value(row.sigma, row.unit)}。`;
  const dialog = open(row.name, `<h3>${question}</h3>
    <p class="reading">${esc(row.start ? row.start + ' 至 ' + row.as_of : '暂无共同区间')} · ${data.lag} 个共同观测间隔</p>
    <div class="evidence-numbers">${[[row.left, row.left_change, row.left_unit], [row.right, row.right_change, row.right_unit],
      ['偏离度', row.z, 'σ']].map(([label, v, unit]) => `<span>${esc(label)}<b>${value(v, unit, true)}</b></span>`).join('')}</div>
    <div class="evidence-rule"><b>${condition(row.condition_met)}</b><span>条件：${esc(row.description)}</span></div>
    <div class="evidence-rule"><b>${condition(row.threshold_met)}</b><span>阈值：${esc(row.metric)} 的偏离度 ${sign}${data.threshold}σ</span></div>
    <p class="reading">${reason}</p>
    <div class="evidence-controls">${segments('背离图表', 'basis', [['score', '滚动偏离'], ['raw', '指标变化']], valid ? 'score' : 'raw')}
      <b>${status[row.status]}</b></div>
    <div class="chart" data-evidence></div>
    ${valid ? `<h3>阈值敏感性</h3>
      <div class="sample-counts">${row.sensitivity.map(({ level, count }) =>
        `<span>${sign}${level}σ <b>${count} / ${row.evaluated}</b></span>`).join('')}</div>` : ''}
    <p class="reading">各日只用此前 60 个五期变化作基准。统计最近可评估日期内同时满足方向和阈值的天数，包含本期。窗口重叠且历史值可能修订，计数不能当作胜率。</p>
    <h3>如何复核</h3><p class="reading">${check}</p>
    <a href="${href}" class="btn">${name} ${icon('arrowUpRight')}</a>`);
  const render = (score) => {
    const el = $('[data-evidence]', dialog);
    charts.clear(el);
    chartOrEmpty(el, score ? row.scores : row.history, {
      name: row.metric, unit: score ? 'σ' : row.unit, area: false,
      references: score ? [{ value: row.direction * data.threshold, label: sign + data.threshold + 'σ' }] : [],
    });
  };
  $$('[data-basis]', dialog).forEach((b) => {
    b.onclick = () => { pressed(b); render(b.dataset.basis === 'score'); };
  });
  render(valid);
}

function riskTable(risk) {
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>资产</th><th>区间回报</th><th>年化波动</th><th>最大回撤</th><th>收益/波动</th><th>Calmar</th></tr></thead>
    <tbody>${Object.entries(risk).map(([id, item]) =>
      `<tr><td><a href="${assetPath(id)}">${id}</a></td><td class="${tone(item.return)}">${fmtPct(item.return)}</td>
        <td>${fmtPct(item.volatility, 2, false)}</td><td>${fmtPct(item.drawdown)}</td>
        <td>${isNum(item.return_vol_ratio) ? fmtNum(item.return_vol_ratio, 2) : '—'}</td>
        <td>${isNum(item.calmar) ? fmtNum(item.calmar, 2) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
}

function corrCellStyle(v, isDiag) {
  const dark = document.documentElement.dataset.theme === 'dark';
  if (isDiag) {
    return {
      bg: dark ? '#1b1e28' : '#eef1f6',
      fg: dark ? '#7e8699' : '#858e9f',
    };
  }
  const n = Math.max(-1, Math.min(1, Number(v) || 0));
  const abs = Math.abs(n);
  const lerp = (a, b, t) => Math.round(a + (b - a) * t);
  const mix = (c1, c2, t) => `rgb(${lerp(c1[0], c2[0], t)}, ${lerp(c1[1], c2[1], t)}, ${lerp(c1[2], c2[2], t)})`;
  // 5-stop perceptual diverging crimson <-> neutral <-> cobalt ramp (matches charts.correlationHeatmap)
  const negFar = dark ? [185, 56, 85] : [201, 59, 82];
  const negMid = dark ? [107, 44, 61] : [243, 183, 192];
  const zero = dark ? [28, 32, 42] : [241, 243, 247];
  const posMid = dark ? [29, 76, 122] : [166, 204, 248];
  const posFar = dark ? [44, 132, 214] : [29, 92, 214];
  let bg;
  if (n >= 0) {
    bg = abs <= 0.5 ? mix(zero, posMid, abs / 0.5) : mix(posMid, posFar, (abs - 0.5) / 0.5);
  } else {
    bg = abs <= 0.5 ? mix(zero, negMid, abs / 0.5) : mix(negMid, negFar, (abs - 0.5) / 0.5);
  }
  const strong = abs >= 0.52;
  const fg = dark ? '#f4f6fb' : (strong ? '#ffffff' : '#161c28');
  return { bg, fg };
}

function matrix(corr) {
  const keys = Object.keys(corr);
  const headerCells = keys.map((k, ci) => {
    const meta = instruments[k];
    const hue = meta ? `var(--${meta[2]})` : 'var(--accent)';
    return `<span class="mx-col-head" data-mc="${ci}"><i class="mx-dot" style="background:${hue}"></i>${esc(k)}</span>`;
  }).join('');
  const bodyRows = keys.map((id, ri) => {
    const meta = instruments[id];
    const hue = meta ? `var(--${meta[2]})` : 'var(--accent)';
    const label = meta ? meta[0] : '';
    const rowHead = `<span class="mx-row-head" data-mr="${ri}" title="${esc(label)}"><i class="mx-dot" style="background:${hue}"></i><b>${esc(id)}</b>${label ? `<small>${esc(label)}</small>` : ''}</span>`;
    const cells = keys.map((other, ci) => {
      const v = corr[id][other];
      const isDiag = id === other;
      const { bg, fg } = corrCellStyle(v, isDiag);
      const toneDesc = isDiag ? '自相关基准' : charts.correlationTone(v);
      return `<button type="button" class="mx-cell ${isDiag ? 'is-diag' : ''}" data-r="${ri}" data-c="${ci}" data-pair-label="${esc(`${id} × ${other}`)}" data-corr-val="${isNum(v) ? Number(v).toFixed(2) : '—'}" data-corr-desc="${esc(toneDesc)}" style="background:${bg};color:${fg}" title="${esc(`${id} × ${other}: ${isNum(v) ? Number(v).toFixed(2) : '—'} · ${toneDesc}`)}">${isNum(v) ? fmtNum(v, 2) : '—'}</button>`;
    }).join('');
    return rowHead + cells;
  }).join('');
  return `<div class="matrix-wrap">
    <div class="matrix-head">
      <div class="matrix-readout" data-corr-readout>悬停任意单元格查看跨资产相关结构与对冲属性</div>
      <div class="matrix-legend" aria-hidden="true">
        <span>−1.0 负相关</span>
        <i class="matrix-scale"></i>
        <span>0</span>
        <i class="matrix-scale is-pos"></i>
        <span>+1.0 正相关</span>
      </div>
    </div>
    <div class="matrix" style="--columns:${keys.length}">
      <span class="mx-corner">资产</span>${headerCells}${bodyRows}
    </div>
  </div>`;
}

function bindMatrixHover(container) {
  const grid = $('.matrix', container);
  const readout = $('[data-corr-readout]', container);
  if (!grid || !readout) return;
  const defaultText = readout.textContent;
  const clearHover = () => {
    $$('.is-cross, .is-hover', grid).forEach((el) => el.classList.remove('is-cross', 'is-hover'));
    readout.textContent = defaultText;
  };
  const highlight = (cell) => {
    $$('.is-cross, .is-hover', grid).forEach((el) => el.classList.remove('is-cross', 'is-hover'));
    const r = cell.dataset.r;
    const c = cell.dataset.c;
    cell.classList.add('is-hover');
    $$(`[data-mr="${r}"], [data-mc="${c}"], .mx-cell[data-r="${r}"], .mx-cell[data-c="${c}"]`, grid)
      .forEach((el) => { if (el !== cell) el.classList.add('is-cross'); });
    readout.innerHTML = `<strong>${esc(cell.dataset.pairLabel)}</strong><span class="mx-readout-val">${esc(cell.dataset.corrVal)}</span><em>${esc(cell.dataset.corrDesc)}</em>`;
  };
  grid.addEventListener('mouseover', (e) => {
    const cell = e.target.closest('.mx-cell');
    if (cell) highlight(cell);
  });
  grid.addEventListener('focusin', (e) => {
    const cell = e.target.closest('.mx-cell');
    if (cell) highlight(cell);
  });
  grid.addEventListener('mouseleave', clearHover);
}

function movingAverage(points, size) {
  return points.map((_, i) => i + 1 < size ? null :
    points.slice(i + 1 - size, i + 1).reduce((sum, p) => sum + p.v, 0) / size);
}

function workbench(root, data, asset, params) {
  const desk = $('[data-bench]', root);
  const market = data.markets;
  const windows = asset ? asset.risk : market.windows;
  const available = periods.filter(([key]) => windows[key]);
  let windowSize = available.find(([key]) => key === Number(params.period))?.[0] ??
    (windows[60] ? 60 : available[0]?.[0]);
  const views = asset ? [['trend', '价格走势'], ['risk', '风险指标']] :
    [['trend', '走势对比'], ['corr', '相关矩阵'], ['risk', '风险指标']];
  let mode = views.some(([key]) => params.mode === key) ? params.mode : 'trend';
  const muted = new Set();
  if (!windowSize) {
    desk.innerHTML = emptyState('暂无可比区间', '需要至少 21 个有效价格，并排除过期或长期中断的序列。');
    return;
  }
  desk.innerHTML = `<div class="bench-actions">${segments('研究视图', 'mode', views, mode)}
      <div class="bench-tools">${segments('观察窗口', 'period', available, windowSize)}
        <button type="button" class="tool" data-snapshot title="导出图表 PNG" aria-label="导出图表 PNG">${icon('camera')}</button>
        <button type="button" class="tool" data-focus-mode title="专注模式 · Shift F" aria-label="专注模式">${icon('expand')}</button>
      </div></div>
    <div class="bench-content"></div><footer></footer>`;
  const area = $('.bench-content', desk);
  const footer = $('footer', desk);
  const render = () => {
    $('[data-snapshot]', desk).disabled = mode !== 'trend';
    const item = windows[windowSize];
    const days = (asset ? asset.points.map((p) => p.d) : market.dates).slice(-windowSize - 1);
    const dates = `${days[0]} — ${days.at(-1)}`;
    charts.clear($('.chart', area));
    let note;
    if (mode === 'corr') {
      area.innerHTML = matrix(item.corr);
      bindMatrixHover(area);
      note = '共同区间收益 · Pearson 相关系数 · 悬停高亮行列对冲关系';
    } else if (mode === 'risk') {
      area.innerHTML = riskTable(asset ? { [asset.id]: item } : item.risk);
      note = '样本波动 × √252 · 峰谷回撤';
    } else {
      const lines = asset ? [
        { name: asset.id, color: color(asset.id), data: asset.points.map((p) => p.v).slice(-days.length) },
        ...[20, 60].map((n, i) => ({
          name: 'MA' + n, color: cssVar(i ? '--violet' : '--gold'), data: movingAverage(asset.points, n).slice(-days.length),
        })).filter((l) => isNum(l.data.at(-1))),
      ] : Object.keys(item.risk).map((key) => {
        const values = market.values[key].slice(-days.length);
        return { name: key, color: color(key), data: values.map((v) => (v / values[0] - 1) * 100) };
      });
      if (lines.every((l) => muted.has(l.name))) muted.clear();
      const shown = lines.filter((l) => !muted.has(l.name));
      area.innerHTML = `<div class="line-key">${lines.map((l) =>
        `<button type="button" data-line="${l.name}" style="--key:${l.color}" aria-pressed="${!muted.has(l.name)}"
          title="显示或隐藏 ${l.name}"><i></i>${l.name}<b>${asset ? fmtNum(l.data.at(-1)) : fmtPct(l.data.at(-1))}</b></button>`
      ).join('')}</div><div class="chart bench-chart"></div>`;
      charts.researchLines($('.chart', area), days, shown, !asset);
      note = asset ? `${instruments[asset.id][3]} · ${asset.stale ? '滞后观测' : asset.id === 'USD/JPY' ? '纽约午间' : '收盘序列'}`
        : `${lines.length}/5 类资产 · 共同起点累计回报`;
    }
    for (const a of $$('.asset-card, .back-row a', root)) {
      const url = a.hash.split('?')[0];
      const search = new URLSearchParams(a.hash.split('?')[1]);
      search.set('period', windowSize);
      if (mode === 'risk') search.set('mode', mode);
      else search.delete('mode');
      a.hash = url + '?' + search;
    }
    footer.innerHTML = `<span>${note}</span><time>${dates}</time>`;
  };
  desk.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { mode: next, period, line } = button.dataset;
    if (line) {
      if (muted.has(line)) muted.delete(line);
      else if ($$('[data-line][aria-pressed=true]', desk).length > 1) muted.add(line);
      else return;
      render();
      $$('[data-line]', desk).find((b) => b.dataset.line === line)?.focus({ preventScroll: true });
      return;
    }
    if (button.hasAttribute('data-snapshot')) {
      charts.exportPNG($('.bench-chart', area), `Starmap-${asset?.id.replace('/', '-') || 'assets'}-${windowSize}-${data.cutoff}.png`, {
        title: (asset ? instruments[asset.id][3] : '跨资产累计回报') + ' · ' + windowSize + ' 期',
        detail: [$('time', footer).textContent, asset ? $('span', footer).textContent : '共同观测 · 美东收盘对齐'].join(' · '),
      });
    }
    if (!next && !period) return;
    if (next) mode = next;
    if (period) windowSize = Number(period);
    pressed(button);
    const query = new URLSearchParams({ mode, period: windowSize });
    if (asset) query.set('asset', asset.id);
    history.replaceState(null, '', '#/brief?' + query);
    render();
  });
  render();
}

function focusResearch(data, asset) {
  const [index, target, label, description] = {
    SPY: [0, '#/signals?section=breadth', '市场宽度与轮动', '对比 SPY 与等权 RSP，再看均线上方个股比例和行业集中度。'],
    TLT: [3, '#/liquidity', '利率与信用分层', '长债 ETF 的价格受久期和票息影响。对照实际利率和不同评级利差，分开观察利率风险与信用风险。'],
    'USD/JPY': [4, '#/liquidity', '广义美元变动分解', 'USD/JPY 下降表示日元升值。广义美元和双边汇率的差异有助于区分美元共同变化与日元特有变化。'],
    GLD: [5, '#/signals?section=cross', '黄金与实际利率', '用实际利率核对金价，再比较黄金与比特币 ETF 的相对表现。ETF 价格无法确认金银实物短缺。'],
    IBIT: [5, '#/signals?section=risk', '风险定价与波动', 'IBIT 只覆盖美股交易时段。结合黄金与信用市场，区分独立回撤和多类风险资产同步下跌。'],
  }[asset.id];
  const r = data.radar[index];
  return `<section class="panel focus-research">${title('layers', '研究线索')}
    <h3>${instruments[asset.id][3]}</h3><p class="reading">${description}</p>
    <div class="focus-returns">${periods.map(([n]) => `<div>${n} 期回报<b class="${tone(asset.risk[n]?.return)}">${fmtPct(asset.risk[n]?.return)}</b></div>`).join('')}</div>
    <button type="button" class="focus-check" data-pair="${index}">${esc(r.name)}<b>${value(r.z, 'σ', true)}</b>${icon('chevronRight')}</button>
    <a class="btn" href="${target}">${label} ${icon('arrowUpRight')}</a>
  </section>`;
}

function saveReport(data) {
  const { markets, funding, liquidity, radar: rows, calendar: schedule } = data;
  const focus = lead(data);
  const lines = [
    `# 星图 · 跨资产晨报 | ${data.cutoff} ET`,
    `生成于 ${data.generated_at}。日频数据按美东 16 时截断，可能延迟。仅供研究。`,
    focus ? `**${focus.row.name}**　${focus.text}` : '当前无可评估的背离组。',
    `## 宏观与融资`,
    `- 周期分类 ${data.cycle.label}（${data.cycle.as_of?.slice(0, 7) || '—'}）`,
    `- 净流动性 4 期变化 ${value(liquidity.change, ' B', true)}（${liquidity.as_of || '—'}）`,
    `- SOFR − IORB ${value(funding.value, ' bp', true)}（${funding.as_of || '—'}）`,
    '## 主要资产 · 各自最近一期',
    ...markets.assets.map((r) => `- ${r.id} ${fmtNum(r.value)}　${fmtPct(r.change)}（${r.as_of || '—'}${r.stale ? ' · 滞后' : ''}）`),
    '## 背离监测 · 5 期变化与此前 60 期基准',
    ...rows.map((r, i) => `- ${r.name}（${r.as_of || '—'}） ${status[r.status]}，${value(r.z, 'σ', true)}。${r.left} ${value(r.left_change, r.left_unit, true)}，${r.right} ${value(r.right_change, r.right_unit, true)}。${r.description}（${condition(r.condition_met)}），${r.direction > 0 ? '≥ +' : '≤ −'}${data.threshold}σ（${condition(r.threshold_met)}）。${questions[i][1]}`),
    '## 未来 14 天 · 美东',
    ...schedule.events.map((e) => `- ${e.date} [${e.name}](${e.url}) ${e.time || ''} ${e.cusip || ''}`),
    schedule.missing.length ? `待核实日程　${schedule.missing.join('、')}` : '',
    '## 数据来源',
    ...Object.entries(data.sources).map(([key, s]) => `- ${key}　${s.source || '缺失'} ${s.basis || ''}　${s.as_of || '—'} ${data.stale.includes(key) ? '滞后' : ''} ${s.fetched_at || ''} ${s.url || ''}`),
  ];
  const anchor = document.createElement('a');
  anchor.download = `STARMAP-${data.cutoff}.md`;
  anchor.href = URL.createObjectURL(new Blob([lines.join('\n\n')], { type: 'text/markdown;charset=utf-8' }));
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 3000);
}

export async function mount(root, params, ctx) {
  root.innerHTML = `<section class="desk"><h1>跨资产晨报</h1>${loadingInline('正在对齐美东收盘与宏观观测…')}
    <div class="sk-grid sk-2"><div class="sk sk-panel"></div><div class="sk sk-panel"></div></div></section>`;
  const data = await api.get('/api/macro/brief', { signal: ctx.signal, timeout: 20000 });
  if (!ctx.isActive()) return;
  const assets = data.markets.assets;
  const asset = assets.find((r) => r.id === params.asset);
  const issues = [...new Set([...data.missing, ...data.stale, ...assets.filter((a) => a.stale).map((a) => a.id)])];
  root.innerHTML = `<section class="desk">
    <div class="desk-head"><div><h1>跨资产晨报</h1><span>${icon('calendar', 15)} ${esc(data.cutoff)} · 美东截止日</span></div>
      <div>${sourceButton(data)}<button type="button" class="btn primary" data-export>${icon('download')}导出晨报</button></div>
    </div>
    ${issues.length ? `<p class="desk-warn">${icon('alert', 15)}部分数据滞后或缺失，受影响的监测暂停评估。${esc(issues.join('、'))}</p>` : ''}
    ${tiles(assets, asset?.id)}
    ${asset ? `<div class="back-row"><a href="#/brief">${icon('arrowLeft')}全部资产</a>${instruments[asset.id][3]} · ${asset.id}</div>` : ''}
    <section class="bench" data-bench></section>
    ${asset ? '' : highlight(data)}
    <div class="desk-grid">
      ${asset ? focusResearch(data, asset) : radar(data)}
      <div class="brief-side">
      <section class="panel">${title('activity', '宏观与融资', `<a href="#/liquidity">流动性传导 ${icon('chevronRight', 14)}</a>`)}
        ${macroRows(data)}</section>
      ${calendar(data.calendar)}
      </div>
    </div>
  </section>`;
  const strip = $('.asset-strip', root);
  const activeCard = $('[aria-current]', strip);
  if (activeCard) strip.scrollLeft = activeCard.offsetLeft - (strip.clientWidth - activeCard.offsetWidth) / 2;
  const open = bindSheet(root, data);
  workbench(root, data, asset, params);
  $$('[data-spark]', root).forEach((el, i) => {
    const item = assets[i];
    charts.sparkline(el, item.points.slice(-40).map((p) => p.v), item.change >= 0);
  });
  $$('[data-pair]', root).forEach((button) => {
    button.onclick = () => evidence(open, data, Number(button.dataset.pair));
  });
  $('[data-export]', root).onclick = () => saveReport(data);
}
