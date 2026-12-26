import { api } from '../api.js';
import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { $, $$, esc, fmtDate, fmtNum, fmtSigned as signed, safeUrl } from '../utils.js';
import { asOfBadge, bindSections, briefLink, viewHead } from './common.js';

export const meta = {
  title: '宏观研究',
  eyebrow: 'MACRO RESEARCH',
};

const RANGE_OPTIONS = [
  [1, '1 年'],
  [3, '3 年'],
  [5, '5 年'],
  [10, '10 年'],
  [12, '全部'],
];
const CURVE_HORIZON_OPTS = [
  ['1w', '1 周前'],
  ['1m', '1 月前'],
  ['3m', '3 月前'],
  ['6m', '6 月前'],
  ['1y', '1 年前'],
  ['2y', '2 年前'],
];
const FRED_CSV = 'FRED fredgraph.csv';
const FRED_BASE = 'https://fred.stlouisfed.org/series/';

const CARD_CONFIG = [
  { id: 'CFNAIMA3', label: '全国活动指数', frequency: '月频', digits: 2 },
  { id: 'PCEPILFE', label: '核心 PCE 同比', frequency: '月频', digits: 2 },
  { id: 'UNRATE', label: '失业率', frequency: '月频', digits: 1 },
  { id: 'DFEDTARU', label: '联邦基金目标区间', frequency: '日频', digits: 2 },
  { id: 'DFII10', label: '10Y 实际利率', frequency: '日频', digits: 2 },
  { id: 'NFCI', label: 'NFCI 金融条件', frequency: '周频', digits: 2 },
];

const WATCH_STATUS_LABELS = {
  triggered: '已触发',
  watch: '警惕',
  clear: '常态',
  unknown: '缺数',
};

function isValue(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
}

function hasPoints(points) {
  return Array.isArray(points) && points.some((point) => isValue(point?.v));
}

function hasCurvePoints(points) {
  return Array.isArray(points) && points.some((point) => isValue(point?.value));
}

function externalLink(url, label, className = '') {
  const safe = safeUrl(url);
  if (!safe) return '';
  return `<a class="${esc(className)}" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(label)} ${ui.icon('external', 11)}</a>`;
}

function rangeSwitch(zone, active) {
  return `<div class="macro-range" data-range-group="${esc(zone)}" role="group" aria-label="${esc(zone)} 研究区时间范围">${RANGE_OPTIONS
    .map(([years, label]) => `<button type="button" data-zone-range="${esc(zone)}" data-years="${years}" class="${years === active ? 'active' : ''}" aria-pressed="${years === active}">${label}</button>`)
    .join('')}</div>`;
}

function sectionHead(sub, zone, active) {
  return `<div class="research-toolbar"><p><strong>观察区间</strong><span>${esc(sub)}</span></p>${rangeSwitch(zone, active)}</div>`;
}

function panel({ title, sub = '', body = '', actions = '', className = '' }) {
  return `<section class="panel macro-panel ${esc(className)}"><div class="panel-head"><div class="panel-title">${esc(title)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</div>${actions ? `<div class="panel-actions">${actions}</div>` : ''}</div><div class="panel-body">${body}</div></section>`;
}

function chartDiv(key, className = '') {
  return `<div class="chart macro-chart ${esc(className)}" data-chart="${esc(key)}"></div>`;
}

function inlineStats(items) {
  return `<dl class="macro-inline-stats">${items.map((item) => `<div><dt>${esc(item.label)}</dt><dd>${esc(item.value)}</dd><dd class="macro-stat-date${item.sub ? '' : ' is-date'}">${item.sub ? esc(item.sub) : esc(fmtDate(item.asOf))}</dd></div>`).join('')}</dl>`;
}

function macroCard(config, card, data) {
  const current = card || {};
  const digits = current.decimals ?? config.digits;
  let value = fmtNum(current.value, digits);
  let unit = current.unit === 'index' ? '' : current.unit || '';
  let detail = '';
  let deltaSuffix = '';
  if (config.id === 'CFNAIMA3') {
    detail = '0 为趋势中性；−0.70 为历史观察参考';
  } else if (config.id === 'PCEPILFE') {
    const annualized = data.inflation?.core_pce_3m_annualized;
    const annualizedDate = data.inflation?.as_of?.core_pce_3m_annualized;
    detail = `3 个月年化 ${fmtNum(annualized, 2)}% · 观测 ${fmtDate(annualizedDate)}`;
    deltaSuffix = ' pp';
  } else if (config.id === 'UNRATE') {
    detail = `官方 Sahm ${fmtNum(current.sahm, 2)} pp · 观测 ${fmtDate(current.sahm_as_of)}`;
    deltaSuffix = ' pp';
  } else if (config.id === 'DFEDTARU') {
    const lower = current.target_lower ?? data.policy?.target_lower;
    const upper = current.target_upper ?? data.policy?.target_upper;
    const effective = current.effective ?? data.policy?.effective;
    value = isValue(lower) && isValue(upper) ? `${fmtNum(lower, 2)}%–${fmtNum(upper, 2)}%` : '—';
    unit = '';
    detail = `EFFR ${fmtNum(effective, 2)}% · 观测 ${fmtDate(current.effective_as_of ?? data.policy?.series_as_of?.effective)}`;
    deltaSuffix = ' pp';
  } else if (config.id === 'DFII10') {
    detail = '10 年期通胀保值国债实际收益率';
    deltaSuffix = ' pp';
  } else if (config.id === 'NFCI') {
    detail = '0 为长期均值；变化按四个周度观测计算';
  }
  const delta = signed(current.delta, digits, deltaSuffix);
  const deltaLabel = config.id === 'DFEDTARU' ? `中值${current.delta_label || '较上期'}` : current.delta_label || '较上期';
  const pctBadge = isValue(current.percentile) ? `<i class="mc-pct" title="12 年窗口历史分位">P${fmtNum(current.percentile, 0)}</i>` : '';
  return `<button type="button" class="macro-card" title="${esc(config.frequency)} · ${esc(detail)}" data-macro-card="${esc(config.id)}" aria-expanded="false" aria-controls="macro-card-drawer">
    <span class="mc-chevron" aria-hidden="true"></span>
    <span class="mc-top">${esc(config.label)}${pctBadge}</span>
    <span class="mc-value">${esc(value)}${unit ? `<small>${esc(unit)}</small>` : ''}</span>
    <span class="mc-foot"><span>${esc(deltaLabel)} <b>${esc(delta)}</b></span><span data-card-obs="${esc(config.id)}">观测 ${esc(fmtDate(current.as_of))}</span></span>
  </button>`;
}

function frameworkCockpit(framework) {
  const pillars = framework?.pillars || [];
  if (!pillars.length) return '';
  return `<div class="macro-pillars" role="group" aria-label="五维宏观框架总览">${pillars.map((p) => `
    <button type="button" class="macro-pillar tone-${esc(p.tone || 'neutral')}" data-jump-section="${esc(p.section || 'cycle')}" title="${esc(p.watch || '')}">
      <header><span>${esc(p.title)}</span><em class="watch-badge tone-${esc(p.tone || 'neutral')}">${esc(p.regime)}</em></header>
      <strong>${esc(p.primary)}</strong>
      <p class="pillar-sub">${esc(p.secondary)}</p>
      <p class="pillar-watch">${esc(p.watch)}</p>
    </button>`).join('')}</div>`;
}

function lclScorecard(framework) {
  const stages = framework?.lcl_scorecard || [];
  if (!stages.length) return '';
  return panel({
    title: '领先 · 同步 · 滞后（LCL）宏观传导矩阵',
    sub: '沿宏观传导链条分层核对，辨别周期拐点是否由金融/地产向实体与通胀扩散',
    className: 'macro-lcl-panel span-full',
    body: `<div class="macro-lcl-grid">${stages.map((stage) => `
      <div class="lcl-col stage-${esc(stage.stage)}">
        <h3>${esc(stage.label)}</h3>
        <dl>${(stage.items || []).map((item) => `
          <div>
            <dt>${esc(item.name)}<time>${esc(fmtDate(item.as_of))}</time></dt>
            <dd><b>${esc(item.value)}</b><span>${esc(item.meta || '')}</span></dd>
          </div>`).join('')}</dl>
      </div>`).join('')}</div>`,
  });
}

function watchUnit(item) {
  if (!isValue(item.value)) return '';
  if (item.unit) return ` ${item.unit}`;
  return item.id === 'cfnai_3m' ? '' : ' pp';
}

function recessionWatch(rows) {
  const order = ['sahm', 'cfnai_3m', 'indpro_yoy', 'curve_10y3m', 'hy_oas'];
  const list = order.map((id) => (rows || []).find((item) => item.id === id)).filter(Boolean);
  if (!list.length) return ui.emptyState('衰退观察证据暂不可用', '核心衰退与压力观测均未返回有效数据。');
  return `<div class="macro-watch-list">${list.map((item) => {
    const statusLabel = WATCH_STATUS_LABELS[item.status] || '观察';
    const toneClass = item.tone || 'neutral';
    const decimals = item.id === 'hy_oas' ? 0 : 2;
    const metaBits = [];
    if (isValue(item.percentile)) metaBits.push(`分位 P${fmtNum(item.percentile, 0)}`);
    if (isValue(item.delta_3m)) metaBits.push(`3M ${signed(item.delta_3m, decimals)}${item.unit ? ' ' + item.unit : ''}`);
    return `<article class="macro-watch-row is-${esc(toneClass)}" title="${esc(item.detail)} ${esc(item.threshold_note)}">
      <header>
        <div class="watch-title"><h3>${esc(item.label)}</h3><span class="watch-badge tone-${esc(toneClass)}">${esc(statusLabel)}</span></div>
        <time>${esc(fmtDate(item.as_of))}</time>
      </header>
      <div class="macro-reading">
        <div>
          <strong>${fmtNum(item.value, decimals)}${watchUnit(item) ? `<small>${esc(watchUnit(item))}</small>` : ''}</strong>
          ${metaBits.length ? `<span class="watch-meta">${esc(metaBits.join(' · '))}</span>` : ''}
        </div>
        <div class="macro-spark" data-watch="${esc(item.id)}" aria-hidden="true"></div>
      </div>
      <p>${esc(item.threshold_note?.split('；')[0] || item.detail || '当前观测暂不可用。')}</p>
    </article>`;
  }).join('')}</div>`;
}

function fomcDocumentLink(url, label, date = '') {
  const link = externalLink(url, `${label}${date ? ` · ${date}` : ''}`);
  return link || `<span class="fomc-link-empty">${esc(label)}暂不可用</span>`;
}

function renderDiffSpans(diff) {
  if (!diff?.spans?.length) return '<p class="fomc-empty">暂无相邻两期官方声明文本可供逐词对比。</p>';
  return `<div class="fomc-diff-meta">
      <span>对比区间：<b>${esc(diff.from_date)}</b> → <b>${esc(diff.to_date)}</b></span>
      <span>新增 <b class="diff-add-num">+${diff.added_words}</b> 词 · 删减 <b class="diff-del-num">−${diff.removed_words}</b> 词 · 改动率 <b>${fmtNum(diff.change_ratio_pct, 1)}%</b></span>
    </div>
    <div class="fomc-diff-body">${diff.spans.map((span) => {
      if (span.op === 'insert') return `<ins class="fomc-ins">${esc(span.text)}</ins> `;
      if (span.op === 'delete') return `<del class="fomc-del">${esc(span.text)}</del> `;
      return `${esc(span.text)} `;
    }).join('')}</div>`;
}

function renderDimensions(dimensions = []) {
  if (!dimensions.length) return '<p class="fomc-empty">官方声明维度拆解暂不可用。</p>';
  return `<div class="fomc-dim-grid">${dimensions.map((dim) => `
    <article class="fomc-dim-card ${dim.changed ? 'is-changed' : ''}">
      <header>
        <h4>${esc(dim.label)}</h4>
        <span class="watch-badge ${dim.changed ? 'tone-warning' : 'tone-neutral'}">${dim.changed ? '措辞变更' : '延续原表述'}</span>
      </header>
      <p class="fomc-dim-cur">${esc(dim.current || '本期未显式提及')}</p>
      ${dim.changed && dim.previous ? `<p class="fomc-dim-prev"><b>上期：</b>${esc(dim.previous)}</p>` : ''}
    </article>`).join('')}</div>`;
}

function renderActionTimeline(toneHistory = []) {
  if (!toneHistory.length) return '';
  const rows = [...toneHistory].reverse();
  return `<div class="fomc-timeline-wrap"><table class="data-table fomc-action-table">
    <thead><tr><th class="text-left">会议日期</th><th class="text-left">决议动作</th><th>目标区间</th><th>投票</th><th>鹰 / 鸽词频</th><th>净倾向</th></tr></thead>
    <tbody>${rows.map((row) => {
      const act = row.delta_bp ? `${row.action} (${row.delta_bp > 0 ? '+' : ''}${row.delta_bp}bp)` : (row.action || '—');
      const toneClass = row.net_score >= 2 ? 'tone-danger' : row.net_score <= -2 ? 'tone-ok' : 'tone-neutral';
      return `<tr>
        <td class="text-left">${esc(row.date)}${row.has_projections ? ' <i class="sep-tag">SEP</i>' : ''}</td>
        <td class="text-left"><b>${esc(act)}</b></td>
        <td>${esc(row.target_range || '—')}</td>
        <td>${esc(row.vote || '—')}</td>
        <td>${row.hawkish_count} / ${row.dovish_count}</td>
        <td><span class="watch-badge ${toneClass}">${row.net_score >= 0 ? '+' : ''}${row.net_score} · ${esc(row.tone_label)}</span></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;
}

function fomcSection(data) {
  const fomc = data.fomc || {};
  const next = fomc.next_meeting;
  const statement = fomc.latest_statement;
  const minutesUrl = fomc.latest_minutes?.url || statement?.minutes_url;
  const minutesDate = fomc.latest_minutes?.date || statement?.date;
  const sepUrl = statement?.sep_url || fomc.latest_sep?.url;
  const sepDate = statement?.sep_url ? statement.date : fomc.latest_sep?.date;
  const recent = (fomc.recent || []).filter((item) => item.statement_url).slice(0, 6);
  const upcoming = (fomc.upcoming || []).slice(0, 4);
  const meetingLabel = next?.date
    ? `${Number(next.date.slice(5, 7))} 月 ${next.day_range || next.date.slice(8)} 日`
    : '—';
  const daysLabel = next?.days_until === null || next?.days_until === undefined
    ? '—'
    : `${next.days_until} 天后`;
  const upcomingRows = upcoming.length
    ? upcoming.map((item) => {
        const label = `${Number(item.date.slice(5, 7))} 月 ${item.day_range || item.date.slice(8)} 日`;
        const days = item.days_until === null || item.days_until === undefined ? '—' : `${item.days_until} 天`;
        return `<div class="fomc-upcoming-row"><span>${esc(item.date)}</span><b>${esc(label)}</b><em>${days}</em>${item.has_projections ? '<i>SEP</i>' : ''}</div>`;
      }).join('')
    : '<p class="fomc-empty">官方日历暂未返回未来会议。</p>';
  const voteLine = statement?.vote || statement?.dissent
    ? `<div class="fomc-vote">${statement.vote ? `投票 ${esc(statement.vote)}` : ''}${statement.dissent ? `<span>${esc(statement.dissent)}</span>` : ''}</div>`
    : '';
  const diffSwitch = `<div class="macro-mode" role="group" aria-label="FOMC 声明视图">
    <button type="button" data-fomc-tab="dims" class="active" aria-pressed="true">五维语言对比</button>
    <button type="button" data-fomc-tab="diff" aria-pressed="false">逐词红绿 Diff</button>
    <button type="button" data-fomc-tab="timeline" aria-pressed="false">历次决议与词频</button>
  </div>`;
  return panel({
    title: 'FOMC 政策声明深度解析与日历',
    sub: '官方会议日程、五维政策措辞演变、相邻声明逐词 Diff 与公开词典鹰鸽追踪',
    className: 'fomc-panel',
    actions: `${diffSwitch}${externalLink(fomc.source_url || 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', '官方日历', 'btn small ghost')}`,
    body: `<div class="fomc-layout">
      <div class="fomc-primary">
        <div class="fomc-next"><span>下一次议息会议</span><strong>${esc(meetingLabel)}</strong><small>${esc(next?.date || '—')}</small><b>${esc(daysLabel)}</b></div>
        <div class="fomc-upcoming-head"><span>未来会议日程</span><small>SEP 含点阵图与经济预测</small></div>
        <div class="fomc-upcoming">${upcomingRows}</div>
        <div class="fomc-documents">
          ${fomcDocumentLink(statement?.url, '最新声明原文', statement?.date)}
          ${fomcDocumentLink(minutesUrl, '最新会议纪要', minutesDate)}
          ${fomcDocumentLink(sepUrl, 'SEP / 点阵图', sepDate)}
        </div>
        ${voteLine}
      </div>
      <div class="fomc-secondary">
        <div data-fomc-pane="dims">${renderDimensions(fomc.dimensions)}</div>
        <div data-fomc-pane="diff" hidden>${renderDiffSpans(fomc.statement_diff)}</div>
        <div data-fomc-pane="timeline" hidden>
          ${chartDiv('fomc-tone', 'macro-chart--compact')}
          ${renderActionTimeline(fomc.tone_history)}
        </div>
      </div>
    </div>
    <details class="fomc-recent"><summary>最近会议原文档案 <span>折叠显示最近 ${recent.length} 次官方声明</span></summary><div class="fomc-recent-list">${recent.length
      ? recent.map((item) => externalLink(item.statement_url, `${item.date} · ${item.day_range || '会议声明'}${item.has_projections ? ' · 含 SEP' : ''}`)).join('')
      : '<p>暂无已发布声明。</p>'}</div></details>
    ${fomc.available === false ? '<p class="fomc-note">FOMC 官方日历暂时不可用；政策利率与泰勒规则图表不受影响。</p>' : `<p class="fomc-note">${esc(fomc.note || '')}</p>`}`,
  });
}

function liquiditySummary(liquidity) {
  const rows = [
    { key: 'net_liquidity', label: '净流动性代理' },
    { key: 'reserves', label: '银行准备金（独立核对）' },
  ];
  return `<div class="macro-liquidity-summary">${rows.map((row) => {
    const sample = liquidity.sample?.[row.key] || {};
    return `<div><h3>${esc(row.label)}</h3><dl>
      <div><dt>最新</dt><dd>${esc(fmtNum(liquidity[row.key], 1))} B</dd></div>
      <div><dt>4 周变化</dt><dd>${esc(signed(liquidity[`${row.key}_change_4w`], 1, ' B'))}</dd></div>
      <div><dt>13 周变化</dt><dd>${esc(signed(liquidity[`${row.key}_change_13w`], 1, ' B'))}</dd></div>
    </dl><p>样本 ${esc(fmtDate(sample.start))} — ${esc(fmtDate(sample.end))} · ${esc(String(sample.observations ?? 0))} 个共同周度观测</p></div>`;
  }).join('')}</div>`;
}

function latestAnchor(...groups) {
  const dates = groups.flatMap((points) => (Array.isArray(points) ? points : []))
    .map((point) => point?.d)
    .filter((date) => typeof date === 'string' && date);
  return dates.length ? dates.sort()[dates.length - 1] : null;
}

function cutoffDate(anchor, years) {
  if (!anchor || years >= 12) return null;
  const date = new Date(`${anchor}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCFullYear(date.getUTCFullYear() - years);
  return date.toISOString().slice(0, 10);
}

function windowSelector(groups, years) {
  const anchor = latestAnchor(...groups);
  const cutoff = cutoffDate(anchor, years);
  return (points) => {
    const list = Array.isArray(points) ? points : [];
    return cutoff ? list.filter((point) => point?.d >= cutoff) : list;
  };
}

function sampleText(points) {
  if (!Array.isArray(points) || !points.length) return '暂无返回观测';
  return `${points[0].d} — ${points[points.length - 1].d} · ${points.length} 个返回观测`;
}

function methodAudit(data) {
  const series = data.series || {};
  const curve = data.curve || {};
  const liquidity = data.liquidity || {};
  const row = (indicator, ids, institution, unit, transform, window, sourceId = '', channel = FRED_CSV, sourceUrl = '') => ({
    indicator, ids, institution, channel, unit, transform, window,
    sourceUrl: sourceUrl || (sourceId ? `${FRED_BASE}${sourceId}` : ''),
  });
  const researchWindow = (points) => `${sampleText(points)}；1/3/5/10/12 年自由切换`;
  const liquidityWindow = (key) => {
    const sample = liquidity.sample?.[key] || {};
    return `${fmtDate(sample.start)} — ${fmtDate(sample.end)} · ${sample.observations ?? 0} 个周度观测`;
  };
  const rows = [
    row('CBO 产出缺口', 'GDPC1 / GDPPOT', 'BEA / 美国国会预算办公室（CBO）', '%', '(实际GDP/潜在GDP−1)×100%；严格按已公布季度交集对齐', researchWindow(series.growth?.output_gap), 'GDPPOT'),
    row('贝弗里奇曲线与 V/U', 'UNRATE / JTSJOR / JTSJOL / UNEMPLOY / JTSQUR', '美国劳工统计局（BLS · JOLTS）', '% / 比值', '月频 UNRATE × JTSJOR 轨迹；V/U=空缺数/失业数；Quits 主动离职率', researchWindow(series.labor?.vu_ratio), 'JTSJOR'),
    row('泰勒规则与 NAIRU', 'FEDFUNDS / EFFR / PCEPILFE / UNRATE / NROU', '美联储 MPR / CBO', '% / bp', '平衡法 r*+π+0.5(π−2)+2(u*−u)、Taylor(1993) 及惯性平滑(ρ=0.85)，提供 r*∈{0.5,1.0,1.5}%', researchWindow(series.taylor?.fedfunds), 'NROU'),
    row('通胀三拆解与粘性 CPI', 'CUSR0000SACL1E / SASLE / SAH1 / CORESTICKM159SFRBATL', 'BLS / 亚特兰大联储', '%', '核心商品、核心服务、住房分项同比与 3M 年化 + 亚特兰大联储粘性核心 CPI', researchWindow(series.inflation?.sticky_core_cpi), 'CORESTICKM159SFRBATL'),
    row('10Y 期限溢价与财政', 'THREEFYTP10 / GFDEGDQ188S / FYFSGDA188S', '美联储理事会 / OMB / 财政部', '%', 'Kim-Wright 10Y 期限溢价 + 预期利率路径(DGS10−TP10)；联邦债务/赤字占 GDP', researchWindow(series.rates?.term_premium_10y), 'THREEFYTP10'),
    row('收益率曲线（8 期限多截面）', 'DGS3MO / 1 / 2 / 5 / 7 / 10 / 20 / 30', '美国财政部 / 美联储 H.15', '% / bp', '共同交易日 8 期限截面，支持 1W/1M/3M/6M/1Y/2Y 自由叠加与变动柱图', `当前 ${fmtDate(curve.as_of)}；缺失期限不补值`, 'DGS10'),
    row('全国活动 / 工业产出 / 地产', 'CFNAIMA3 / INDPRO / PERMIT / USREC', '芝加哥联储 / 美联储 / 人口普查局 / NBER', '多口径', '官方 CFNAI 3M、NBER 工业产出、新屋许可及官方 NBER 衰退期阴影（USREC）', researchWindow(series.growth?.cfnai_3m), 'CFNAIMA3'),
    row('非农 / 失业金 / 薪资', 'PAYEMS / ICSA / CCSA / CES0500000003 / LNS12300060', 'BLS / 美国劳工部 ETA', '千人 / %', '非农 3M/6M 均值、初请/续请 4W 均值、实际薪资（时薪−CPI）与 25–54 岁就业率', researchWindow(series.labor?.payroll_change), 'PAYEMS'),
    row('政策走廊与净流动性', 'DFEDTARU / L / EFFR / SOFR / IORB / WALCL / WDTGAL / RRPONTSYD / WRBWFRBL', '美联储 / 纽约联储 / 财政部', '% / 十亿美元', '共同日 SOFR−IORB 与走廊分位；共同周三净流动性 4W/13W 三因子精确桥接', liquidityWindow('net_liquidity'), 'WALCL'),
    row('金融条件与信用利差', 'NFCI / BAMLC0A0CM / BAMLH0A0HYM2 / BAA10Y', '芝加哥联储 / ICE BofA / Moody\'s', '指数 / bp', 'NFCI 原始周频；IG/HY OAS（3 年）与 Moody\'s Baa−10Y（12 年）换算 bp', researchWindow(series.credit?.nfci), 'NFCI'),
    row('FOMC 声明对比与鹰鸽追踪', 'statement / minutes / SEP', 'Federal Reserve Board', '文本与词频', '相邻两期声明逐词红绿 Diff、五维措辞提取与公开词典鹰鸽词频净差', '最近六次官方会议声明', '', 'Federal Reserve Board 官方网页', 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'),
    row('美联储利率周期 × A 股传导', '000001 / 399006 / 000688 / DFEDTARU', '上交所 / 深交所 / 美联储', '点位 / %', '共享交易日历与议息边界对齐；科创50 仅统计上市后（2019-12-31 起）决议与阶段收益', '2014 至今 · 支持全部/近10年/近5年联动过滤', 'DFEDTARU'),
  ];
  return `<details class="macro-method"><summary>方法、经济理论口径与来源审计 <span>模型公式 · 序列 ID · 样本窗口 · 原始链接</span></summary><div>
    <div class="macro-audit-scroll"><table class="macro-audit-table"><thead><tr><th>模块 / 指标</th><th>序列 ID</th><th>原始机构</th><th>获取渠道</th><th>单位</th><th>理论公式 / 计算口径</th><th>样本窗口</th><th>源链接</th></tr></thead><tbody>${rows.map((item) => `<tr>
      <td>${esc(item.indicator)}</td><td class="macro-id">${esc(item.ids)}</td><td>${esc(item.institution)}</td><td>${esc(item.channel)}</td><td>${esc(item.unit)}</td><td>${esc(item.transform)}</td><td>${esc(item.window)}</td><td>${externalLink(item.sourceUrl, '源页面')}</td>
    </tr>`).join('')}</tbody></table></div>
    <p class="macro-method-note">${esc(data.data_note || '各序列发布频率、参考期与修订机制不同。')} 图中灰色竖向阴影区间为 NBER 官方美国经济衰退期（USREC）。所有理论规则均显式展示参数敏感性，不作黑箱预测。</p>
  </div></details>`;
}

export async function mount(root, params, ctx) {
  const { signal, isActive } = ctx;
  const state = {
    ranges: { policy: 5, rates: 5, inflation: 5, growth: 5, credit: 5 },
    inflationMode: 'yoy',
    cycleAnchor: 'core_pce',
    cycleMonths: 36,
    beveridgeMonths: 36,
    rStar: '1.0',
    curveView: 'levels', // 'levels' | 'shifts'
    curveHorizons: new Set(['1m', '1y']),
    shiftHorizon: '1m',
    bridgeWindow: 4,
    fomcTab: 'dims',
    openCard: '',
    pceRelease: null,
    disposed: false,
  };

  root.innerHTML = `<section class="view">${viewHead({
    eyebrow: meta.eyebrow,
    title: '美国宏观研究',
    sub: '基于中央银行经济理论模型、FOMC 官方声明文本与高频市场定价的全链路宏观分析框架。',
    actions: `<span class="as-of"><span class="dot"></span>正在同步宏观观测…</span>${briefLink}`,
  })}<div class="panel">${ui.loadingInline('正在加载宏观研究与 FOMC 政策数据…')}</div></section>`;

  let data;
  try {
    data = await api.get('/api/macro/overview', { signal, timeout: 60000 });
  } catch (error) {
    if (error?.name === 'AbortError') return undefined;
    root.innerHTML = `<section class="view">${viewHead({ eyebrow: meta.eyebrow, title: '美国宏观研究', sub: '未能加载宏观观测。', actions: briefLink })}<div class="panel">${ui.errorPanel(error.message || '宏观数据加载失败')}</div></section>`;
    ui.bindRetry(root, () => ctx.reload());
    return undefined;
  }
  if (!isActive()) return undefined;

  const series = data.series || {};
  const curve = data.curve || {};
  const policy = data.policy || {};
  const plumbing = policy.plumbing || {};
  const infl = data.inflation || {};
  const inflStruct = data.inflation_structure || {};
  const realRates = data.real_rates || {};
  const tp = data.term_premium || {};
  const fiscal = tp.fiscal || {};
  const labor = data.labor || {};
  const laborSlack = data.labor_slack || {};
  const growth = data.growth || {};
  const outputGap = data.output_gap || {};
  const taylor = data.taylor || {};
  const mktPrice = taylor.market_pricing || {};
  const credit = data.credit || {};
  const liquidity = data.liquidity || {};
  const cycle = data.cycle || {};
  const officialModels = data.official_models || {};
  const officialFeeds = data.official_feeds || {};
  const ebpFeed = officialFeeds.ebp || {};
  const ofrFeed = officialFeeds.ofr_fsi || {};
  const spans = data.recession_spans || [];
  state.cycleAnchor = cycle.anchor || 'core_pce';

  const sourceCards = new Map((Array.isArray(data.cards) ? data.cards : []).map((card) => [card.id, card]));
  const cacheState = data._cache?.refreshing ? '缓存后台刷新中' : data._cache?.stale ? '缓存待更新' : '';
  const policyRange = isValue(policy.target_lower) && isValue(policy.target_upper)
    ? `${fmtNum(policy.target_lower, 2)}%–${fmtNum(policy.target_upper, 2)}%`
    : '—';

  const policyStats = inlineStats([
    { label: '目标区间', value: policyRange, asOf: policy.series_as_of?.target },
    { label: 'EFFR / IORB', value: `${fmtNum(policy.effective, 2)}% / ${fmtNum(policy.iorb, 2)}%`, asOf: policy.series_as_of?.effective },
    { label: 'SOFR − IORB', value: isValue(plumbing.sofr_iorb_bp) ? `${signed(plumbing.sofr_iorb_bp, 1)} bp` : '—', asOf: plumbing.sofr_iorb_as_of },
    { label: '走廊分位 / 近20日正差', value: `${isValue(plumbing.corridor_position_pct) ? fmtNum(plumbing.corridor_position_pct, 0) + '%' : '—'} · ${plumbing.sofr_above_iorb_20d ?? 0}/${plumbing.sofr_sample_20d ?? 0}`, asOf: plumbing.corridor_position_as_of },
  ]);
  const curveStats = inlineStats([
    { label: '21D 曲线形态', value: curve.regime?.label || '—', asOf: curve.regime?.as_of },
    { label: '63D 曲线形态', value: curve.regime_3m?.label || '—', asOf: curve.regime_3m?.as_of },
    { label: '2s5s10s 蝶式', value: isValue(curve.butterfly_2s5s10s?.current_bp) ? `${signed(curve.butterfly_2s5s10s.current_bp, 0)} bp` : '—', asOf: curve.butterfly_2s5s10s?.as_of },
    { label: '10Y−3M 分位', value: isValue(curve.spreads?.[1]?.percentile) ? `P${fmtNum(curve.spreads[1].percentile, 0)}` : '—', asOf: curve.spreads?.[1]?.as_of },
  ]);
  const tpStats = inlineStats([
    { label: '10Y 期限溢价', value: isValue(tp.term_premium_10y) ? `${signed(tp.term_premium_10y, 2)}%` : '—', sub: isValue(tp.tp_change_1m_bp) ? `1M ${signed(tp.tp_change_1m_bp, 0)} bp · P${fmtNum(tp.tp_percentile, 0)}` : '' },
    { label: '预期利率路径', value: isValue(tp.expected_path_10y) ? `${fmtNum(tp.expected_path_10y, 2)}%` : '—', sub: isValue(tp.exp_change_1m_bp) ? `1M ${signed(tp.exp_change_1m_bp, 0)} bp` : '' },
    { label: '联邦债务 / GDP', value: isValue(fiscal.debt_to_gdp) ? `${fmtNum(fiscal.debt_to_gdp, 1)}%` : '—', asOf: fiscal.debt_as_of },
    { label: '财政赤字 / GDP', value: isValue(fiscal.deficit_to_gdp) ? `${signed(fiscal.deficit_to_gdp, 1)}%` : '—', asOf: fiscal.deficit_as_of },
  ]);
  const realRateStats = inlineStats([
    { label: '5Y TIPS 实际', value: isValue(realRates.real5) ? `${fmtNum(realRates.real5, 2)}%` : '—', asOf: realRates.as_of?.real5 },
    { label: '10Y TIPS 实际', value: isValue(realRates.real10) ? `${fmtNum(realRates.real10, 2)}%` : '—', asOf: realRates.as_of?.real10 },
    { label: '10s5s 实际斜率', value: isValue(realRates.real_slope_10s5s) ? `${signed(realRates.real_slope_10s5s, 2)} pp` : '—', asOf: realRates.as_of?.real_slope_10s5s },
    { label: '5y5y − 10Y BE', value: isValue(realRates.forward_minus_be10) ? `${signed(realRates.forward_minus_be10, 2)} pp` : '—', asOf: realRates.as_of?.forward_5y5y },
  ]);
  const creditSpreads = credit.spreads || {};
  const creditStats = inlineStats([
    { label: '投资级 IG OAS', value: isValue(creditSpreads.ig?.current_bp) ? `${fmtNum(creditSpreads.ig.current_bp, 0)} bp` : '—', asOf: creditSpreads.ig?.as_of },
    { label: '高收益 HY OAS', value: isValue(creditSpreads.hy?.current_bp) ? `${fmtNum(creditSpreads.hy.current_bp, 0)} bp` : '—', asOf: creditSpreads.hy?.as_of },
    { label: 'HY − IG 分层', value: isValue(creditSpreads.hy_ig?.current_bp) ? `${fmtNum(creditSpreads.hy_ig.current_bp, 0)} bp` : '—', asOf: creditSpreads.hy_ig?.as_of },
    { label: "Moody's Baa−10Y", value: isValue(creditSpreads.baa10y?.current_bp) ? `${fmtNum(creditSpreads.baa10y.current_bp, 0)} bp` : '—', asOf: creditSpreads.baa10y?.as_of },
  ]);
  const pulseStats = inlineStats([
    { label: '核心 PCE 偏离 2%', value: isValue(infl.core_pce_vs_target) ? `${signed(infl.core_pce_vs_target, 2)} pp` : '—', asOf: infl.as_of?.core_pce_yoy },
    { label: '核心 CPI−PCE 楔差', value: isValue(infl.core_cpi_pce_wedge) ? `${signed(infl.core_cpi_pce_wedge, 2)} pp` : '—', asOf: infl.as_of?.core_cpi_pce_wedge },
    { label: '亚特兰大粘性 CPI', value: isValue(inflStruct.sticky_core_cpi) ? `${fmtNum(inflStruct.sticky_core_cpi, 2)}%` : '—', asOf: inflStruct.as_of?.sticky_core_cpi },
    { label: '核心服务 − 商品', value: isValue(inflStruct.services_minus_goods_pp) ? `${signed(inflStruct.services_minus_goods_pp, 2)} pp` : '—', asOf: inflStruct.as_of?.services_minus_goods_pp },
  ]);
  const mktPriceStats = inlineStats([
    { label: '1Y − EFFR 利差', value: isValue(mktPrice.spread_1y_effr_bp) ? `${signed(mktPrice.spread_1y_effr_bp, 0)} bp` : '—', sub: isValue(mktPrice.implied_1y_cuts_25bp) ? `隐含 ${signed(mktPrice.implied_1y_cuts_25bp, 1)} 次 25bp` : '' },
    { label: '2Y − EFFR 利差', value: isValue(mktPrice.spread_2y_effr_bp) ? `${signed(mktPrice.spread_2y_effr_bp, 0)} bp` : '—', sub: isValue(mktPrice.implied_2y_cuts_25bp) ? `隐含 ${signed(mktPrice.implied_2y_cuts_25bp, 1)} 次 25bp` : '' },
    { label: '实际政策利率', value: isValue(taylor.ex_post_real_rate) ? `${signed(taylor.ex_post_real_rate, 2)}%` : '—', sub: 'EFFR − 核心 PCE' },
    { label: '政策立场评估', value: taylor.stance_label || '—', sub: '基准 r*=1.0% 平衡法' },
  ]);

  const officialCycleStats = inlineStats([
    {
      label: 'Atlanta Fed GDPNow',
      value: isValue(officialModels.gdpnow?.value) ? `${signed(officialModels.gdpnow.value, 2)}%` : '—',
      sub: `当季实时折年 · ${fmtDate(officialModels.gdpnow?.as_of)}`,
    },
    {
      label: 'Chauvet-Piger 衰退概率',
      value: isValue(officialModels.chauvet_piger_prob?.value) ? `${fmtNum(officialModels.chauvet_piger_prob.value, 1)}%` : '—',
      sub: `FRED 公开模型 · ${fmtDate(officialModels.chauvet_piger_prob?.as_of)}`,
    },
    {
      label: 'Fed EBP 12M 衰退模型',
      value: isValue(ebpFeed.latest?.rec_prob_12m) ? `${fmtNum(ebpFeed.latest.rec_prob_12m, 1)}%` : '—',
      sub: `EBP ${signed(ebpFeed.latest?.ebp, 2)} pp · ${fmtDate(ebpFeed.as_of)}`,
    },
    {
      label: 'Fed SLOOS 信贷收紧',
      value: isValue(officialModels.sloos_ci_tightening?.value) ? `${signed(officialModels.sloos_ci_tightening.value, 1)}%` : '—',
      sub: `银行 C&I 净收紧 · ${fmtDate(officialModels.sloos_ci_tightening?.as_of)}`,
    },
  ]);

  const officialInflStats = inlineStats([
    { label: '达拉斯截尾 PCE', value: isValue(officialModels.dallas_trimmed_pce?.value) ? `${fmtNum(officialModels.dallas_trimmed_pce.value, 2)}%` : '—', asOf: officialModels.dallas_trimmed_pce?.as_of },
    { label: '克利夫兰中位数 CPI', value: isValue(officialModels.cleveland_median_cpi?.value) ? `${fmtNum(officialModels.cleveland_median_cpi.value, 2)}%` : '—', asOf: officialModels.cleveland_median_cpi?.as_of },
    { label: '16% 截尾均值 CPI', value: isValue(officialModels.cleveland_trimmed_cpi?.value) ? `${fmtNum(officialModels.cleveland_trimmed_cpi.value, 2)}%` : '—', asOf: officialModels.cleveland_trimmed_cpi?.as_of },
    { label: '雇佣成本 ECI 同比', value: isValue(officialModels.eci_yoy?.value) ? `${fmtNum(officialModels.eci_yoy.value, 2)}%` : '—', sub: `KC LMCI 动量 ${signed(officialModels.lmci_momentum?.value, 2)}` },
  ]);

  const officialExpStats = inlineStats([
    { label: '克利夫兰 1Y 模型预期', value: isValue(officialModels.cleveland_exp_1y?.value) ? `${fmtNum(officialModels.cleveland_exp_1y.value, 2)}%` : '—', asOf: officialModels.cleveland_exp_1y?.as_of },
    { label: '密歇根 1Y 家庭预期', value: isValue(officialModels.michigan_1y?.value) ? `${fmtNum(officialModels.michigan_1y.value, 1)}%` : '—', asOf: officialModels.michigan_1y?.as_of },
    { label: '市场 5y5y 远期通胀', value: isValue(realRates.forward_5y5y) ? `${fmtNum(realRates.forward_5y5y, 2)}%` : '—', asOf: realRates.as_of?.forward_5y5y },
    { label: 'KC LMCI 就业水平', value: isValue(officialModels.lmci_level?.value) ? signed(officialModels.lmci_level.value, 2) : '—', asOf: officialModels.lmci_level?.as_of },
  ]);

  const officialCreditStats = inlineStats([
    { label: 'NFCI 风险 / 信用', value: `${fmtNum(officialModels.nfci_risk?.value, 2)} / ${fmtNum(officialModels.nfci_credit?.value, 2)}`, sub: `杠杆 ${fmtNum(officialModels.nfci_leverage?.value, 2)} · ${fmtDate(officialModels.nfci_risk?.as_of)}` },
    { label: '圣路易斯 STLFSI4', value: isValue(officialModels.stlfsi4?.value) ? signed(officialModels.stlfsi4.value, 2) : '—', sub: `4周 ${signed(officialModels.stlfsi4?.delta, 2)} · ${fmtDate(officialModels.stlfsi4?.as_of)}` },
    { label: 'OFR 金融压力指数', value: isValue(ofrFeed.latest?.fsi) ? signed(ofrFeed.latest.fsi, 2) : '—', sub: isValue(ofrFeed.latest?.percentile_all) ? `历史 P${fmtNum(ofrFeed.latest.percentile_all, 0)} · ${fmtDate(ofrFeed.as_of)}` : 'OFR 官方日频' },
    { label: 'Fed 超额债券溢价 EBP', value: isValue(ebpFeed.latest?.ebp) ? `${signed(ebpFeed.latest.ebp, 2)} pp` : '—', sub: `GZ 利差 ${fmtNum(ebpFeed.latest?.gz_spread, 2)}% · ${fmtDate(ebpFeed.as_of)}` },
  ]);

  const executiveNotes = [
    `增长与实时周期：当前处于「${cycle.label || '观察中'}」，亚特兰大联储 GDPNow 估计为 ${isValue(officialModels.gdpnow?.value) ? `${signed(officialModels.gdpnow.value, 2)}%` : '—'}，CBO 产出缺口 ${signed(outputGap.output_gap_pct, 2, '%')}，Chauvet-Piger 官方衰退概率 ${isValue(officialModels.chauvet_piger_prob?.value) ? `${fmtNum(officialModels.chauvet_piger_prob.value, 1)}%` : '—'}。`,
    `潜在通胀与政策锚：核心 PCE 同比 ${isValue(infl.core_pce_yoy) ? `${fmtNum(infl.core_pce_yoy, 2)}%` : '—'}，达拉斯联储截尾 PCE ${isValue(officialModels.dallas_trimmed_pce?.value) ? `${fmtNum(officialModels.dallas_trimmed_pce.value, 2)}%` : '—'}，克利夫兰中位数 CPI ${isValue(officialModels.cleveland_median_cpi?.value) ? `${fmtNum(officialModels.cleveland_median_cpi.value, 2)}%` : '—'}；平衡泰勒规则立场显示「${taylor.stance_label || '观察中'}」。`,
    `金融条件与系统脆弱性：NFCI 为 ${signed(credit.nfci, 2)}，OFR 金融压力指数 ${isValue(ofrFeed.latest?.fsi) ? signed(ofrFeed.latest.fsi, 2) : '—'}，美联储 EBP ${isValue(ebpFeed.latest?.ebp) ? `${signed(ebpFeed.latest.ebp, 2)} pp` : '—'}，银行 C&I 贷款收紧净比例（SLOOS）${isValue(officialModels.sloos_ci_tightening?.value) ? `${signed(officialModels.sloos_ci_tightening.value, 1)}%` : '—'}。`,
  ];

  const inflationModeSwitch = `<div class="macro-mode" role="group" aria-label="通胀口径">
    <button type="button" data-inflation-mode="yoy" class="active" aria-pressed="true">同比</button>
    <button type="button" data-inflation-mode="ann3" aria-pressed="false">3M 年化</button>
    <button type="button" data-inflation-mode="ann6" aria-pressed="false">6M 年化</button>
  </div>`;
  const cycleControls = `<div class="macro-control-pair">
    <div class="macro-mode" role="group" aria-label="周期通胀锚">
      <button type="button" data-cycle-anchor="core_pce" class="${state.cycleAnchor === 'core_pce' ? 'active' : ''}" aria-pressed="${state.cycleAnchor === 'core_pce'}">核心 PCE 锚</button>
      <button type="button" data-cycle-anchor="core_cpi" class="${state.cycleAnchor === 'core_cpi' ? 'active' : ''}" aria-pressed="${state.cycleAnchor === 'core_cpi'}">核心 CPI</button>
    </div>
    <div class="macro-mode" role="group" aria-label="轨迹月数">
      ${[12, 24, 36, 60].map((m) => `<button type="button" data-cycle-months="${m}" class="${m === state.cycleMonths ? 'active' : ''}" aria-pressed="${m === state.cycleMonths}">${m}M</button>`).join('')}
    </div>
  </div>`;
  const beveridgeControls = `<div class="macro-mode" role="group" aria-label="贝弗里奇窗口">
    ${[[24, '24M'], [36, '36M'], [60, '60M'], [72, '全部']].map(([m, lbl]) => `<button type="button" data-bev-months="${m}" class="${m === state.beveridgeMonths ? 'active' : ''}" aria-pressed="${m === state.beveridgeMonths}">${lbl}</button>`).join('')}
  </div>`;
  const rStarSwitch = `<div class="macro-mode" role="group" aria-label="中性实际利率 r* 假设">
    ${['0.5', '1.0', '1.5'].map((v) => `<button type="button" data-rstar="${v}" class="${v === state.rStar ? 'active' : ''}" aria-pressed="${v === state.rStar}">r*=${v}%</button>`).join('')}
  </div>`;
  const curveSnapshots = curve.snapshots || {};
  const curveToolbar = `<div class="curve-toolbar">
    <div class="macro-mode" role="group" aria-label="曲线展示模式">
      <button type="button" data-curve-view="levels" class="active" aria-pressed="true">曲线截面</button>
      <button type="button" data-curve-view="shifts" aria-pressed="false">变动柱图 (bp)</button>
    </div>
    <div class="curve-horizon-chips" role="group" aria-label="收益率曲线对比时点">
      <span class="curve-mode-hint" data-curve-hint>多选叠加</span>
      ${CURVE_HORIZON_OPTS.map(([key, label]) => {
        const on = state.curveHorizons.has(key);
        const snapDate = curveSnapshots[key]?.as_of;
        return `<button type="button" data-curve-horizon="${key}" class="curve-chip ${on ? 'active' : ''}" aria-pressed="${on}" title="${esc(snapDate ? `${label} 截面 ${snapDate}` : label)}">${label}</button>`;
      }).join('')}
    </div>
  </div>`;
  const bridgeSwitch = `<div class="macro-mode" role="group" aria-label="流动性桥接周期">
    <button type="button" data-bridge-window="4" class="active" aria-pressed="true">4 周桥接</button>
    <button type="button" data-bridge-window="13" aria-pressed="false">13 周桥接</button>
  </div>`;

  root.innerHTML = `<section class="view research-page macro-view">
    ${viewHead({
      eyebrow: meta.eyebrow,
      title: '美国宏观研究',
      actions: `${asOfBadge(data.as_of, '观测期截至')}${cacheState ? `<span class="macro-cache-state">${esc(cacheState)}</span>` : ''}${briefLink}`,
    })}
    <div class="research-strip macro-cards" role="group" aria-label="主要宏观指标">${CARD_CONFIG.map((config) => macroCard(config, sourceCards.get(config.id), data)).join('')}</div>
    <div class="macro-card-drawer" id="macro-card-drawer" data-card-drawer hidden></div>

    <div class="section-holder">
    <div class="section-tabs" data-sections role="group" aria-label="宏观专题"></div>

    <div data-section="cycle" data-label="宏观框架与周期">
      ${frameworkCockpit(data.framework)}
      <div class="pub-takeaways" aria-label="本期宏观要点">
        <div class="pub-takeaways-head"><strong>本期要点</strong><span>基于最新已发布官方观测值自动汇总 · 描述现状不作预测</span><a class="btn small ghost" href="#/stability">进入金融稳定专题 ${ui.icon('arrowUpRight', 12)}</a></div>
        <ul>${executiveNotes.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
      </div>
      <div class="macro-focus-grid">
        <section class="panel macro-panel macro-cycle-panel">
          <div class="panel-head">
            <div class="panel-title">经济周期象限 <span class="sub" data-cycle-sub>CFNAI 3M × 核心 PCE 同比（美联储 2% 锚） · 亮线为近 6 个月方向</span></div>
            <div class="panel-actions">${cycleControls}</div>
          </div>
          <div class="panel-body">
            <dl class="cycle-readings" data-cycle-readings></dl>
            ${chartDiv('cycle', 'macro-chart--cycle')}
            <p class="macro-panel-note">增长以 ${fmtNum(cycle.thresholds?.growth ?? 0, 0)} 为趋势中性，通胀参考线为 ${fmtNum(cycle.thresholds?.inflation ?? 2, 0)}%。优先采用核心 PCE 政策锚并支持切换核心 CPI 对照及 12M–60M 轨迹窗口。</p>
          </div>
        </section>
        ${panel({ title: '衰退与压力独立观察', sub: '5 维度（就业 / 活动 / 工业 / 利差 / 信用）· 近 2 年走势 · 独立证据不合成概率', className: 'macro-watch-panel', body: recessionWatch(data.recession_watch) })}
      </div>
      ${panel({ title: '央行官方模型产出（Nowcast / 公开衰退概率 / 信贷标准）', sub: '全部采用美联储及地区联储公开模型原值，不与上表分项证据混合打分', actions: '<a class="btn small ghost" href="#/stability">查看 FSR 脆弱性热力图</a>', className: 'macro-lcl-panel', body: officialCycleStats })}
      ${lclScorecard(data.framework)}
    </div>

    <div data-section="policy" data-label="FOMC 与货币政策">
      ${sectionHead('泰勒规则、债市隐含路径、FOMC 声明分析与政策走廊（灰带为 NBER 衰退期）', 'policy', state.ranges.policy)}
      <div class="macro-grid">
        ${panel({ title: '泰勒规则与货币政策反应函数', sub: '美联储 MPR 平衡法（Yellen） / Taylor(1993) / 惯性规则（ρ=0.85）vs EFFR', actions: rStarSwitch, body: `<dl class="macro-inline-stats" data-taylor-stats></dl>${chartDiv('taylor-rules')}<p class="macro-panel-note">${esc(taylor.note || '')}</p>` })}
        ${panel({ title: '债市前段利率定价与实际政策立场', sub: '1Y / 2Y 美债减 EFFR（bp）代理未来利率路径预期', body: `${mktPriceStats}${chartDiv('market-pricing')}<p class="macro-panel-note">${esc(mktPrice.note || '')}</p>` })}
      </div>
      ${fomcSection(data)}
      <div class="macro-grid">
        ${panel({ title: '政策走廊与短端资金管道', sub: '目标上下限 / EFFR / SOFR 与 SOFR−IORB 准备金稀缺度', body: `${policyStats}${chartDiv('corridor')}<div class="chart-subhead">SOFR − IORB 隔夜融资利差 <span>单位 bp · 零轴上方代表融资偏紧</span></div>${chartDiv('sofr-spread', 'macro-chart--compact')}` })}
        ${panel({ title: '净流动性、准备金与因子桥接', sub: `十亿美元 · 准备金占总资产 ${isValue(liquidity.components?.reserves_to_assets_pct) ? fmtNum(liquidity.components.reserves_to_assets_pct, 1) + '%' : '—'}`, actions: bridgeSwitch, body: `${liquiditySummary(liquidity)}${chartDiv('liq-bridge', 'macro-chart--compact')}${chartDiv('liquidity', 'macro-chart--multiples')}<p class="macro-panel-note">净流动性为共同周三代理公式 WALCL/1000 − WDTGAL/1000 − RRPONTSYD，不前向填充。</p>` })}
      </div>
    </div>

    <div data-section="rates" data-label="收益率曲线与期限溢价">
      ${sectionHead('控制下方 5 张利率与财政时序图的观察区间（美债收益率曲线截面由卡片内 1W–2Y 独立控制）', 'rates', state.ranges.rates)}
      <div class="macro-grid">
        <section class="panel macro-panel">
          <div class="panel-head"><div class="panel-title">美债收益率曲线（8 期限多截面）<span class="sub" data-curve-sub>当前截面 ${esc(fmtDate(curve.as_of))} · 支持多时点自由叠加或切换期限变动柱图</span></div></div>
          <div class="panel-body">${curveToolbar}<dl class="macro-inline-stats" data-curve-stats></dl>${chartDiv('curve')}</div>
        </section>
        ${panel({ title: '10Y 期限溢价拆解（Kim-Wright）', sub: tp.driver_1m || '10Y 名义 = 预期短期利率路径 + 10Y 期限溢价', body: `${tpStats}${chartDiv('term-premium')}<p class="macro-panel-note">${esc(tp.note || '')}</p>` })}
        ${panel({ title: '期限利差（含倒挂与衰退阴影）', sub: '10Y−3M、10Y−2Y 与 30Y−5Y · 共同交易日差值', body: chartDiv('spreads') })}
        ${panel({ title: '2s5s10s 蝶式与实际利率斜率', sub: '曲线腹部定价（bp）与 10Y−5Y TIPS 实际斜率（pp）', body: chartDiv('butterfly-real-slope', 'macro-chart--multiples') })}
        ${panel({ title: '实际利率与通胀预期分解', sub: '10Y 名义 / 10Y & 5Y 实际 / 10Y 盈亏平衡 / 5y5y 远期', body: `${realRateStats}${chartDiv('real-rates')}` })}
        ${panel({ title: '财政可持续性与债务背景', sub: '联邦总债务占 GDP（季频）与年度财政盈余/赤字占 GDP', body: chartDiv('fiscal', 'macro-chart--multiples') })}
      </div>
    </div>

    <div data-section="inflation" data-label="通胀结构与脉冲">
      ${sectionHead('多周期年化脉冲 + 美联储核心商品/核心服务/房租/粘性通胀三拆解', 'inflation', state.ranges.inflation)}
      <div class="macro-grid">
        ${panel({ title: '通胀脉冲矩阵', sub: '3M / 6M 年化 vs 同比 YoY · 直观判断加速或降温拐点', body: `${pulseStats}${chartDiv('inflation-pulse')}` })}
        ${panel({ title: '通胀趋势（含 2% 目标与衰退带）', sub: '核心 PCE / 核心 CPI / 整体 CPI · 支持同比与 3M/6M 年化切换', actions: inflationModeSwitch, body: chartDiv('inflation') })}
        ${panel({ title: '美联储通胀结构三拆解', sub: `核心服务 ${isValue(inflStruct.core_services_yoy) ? fmtNum(inflStruct.core_services_yoy, 2) + '%' : '—'} · 住房 ${isValue(inflStruct.shelter_yoy) ? fmtNum(inflStruct.shelter_yoy, 2) + '%' : '—'} · 核心商品 ${signed(inflStruct.core_goods_yoy, 2, '%')} · 粘性 CPI ${isValue(inflStruct.sticky_core_cpi) ? fmtNum(inflStruct.sticky_core_cpi, 2) + '%' : '—'}`, body: chartDiv('infl-structure') })}
        ${panel({ title: '薪资-服务通胀螺旋与核心楔差', sub: '私营时薪同比、核心服务通胀与核心 CPI−PCE 楔差', body: chartDiv('wage-infl-wedge', 'macro-chart--multiples') })}
        ${panel({ title: '央行核心趋势通胀（去异常值口径）', sub: '达拉斯联储截尾 PCE、克利夫兰中位数/16% 截尾 CPI 与核心 PCE 同比对照', body: `${officialInflStats}${chartDiv('official-infl')}` })}
        ${panel({ title: '三层通胀预期（模型 / 家庭 / 市场）', sub: '克利夫兰 1Y 模型预期、密歇根 1Y 调查与市场 5y5y 远期盈亏平衡通胀', body: `${officialExpStats}${chartDiv('official-exp')}` })}
      </div>
    </div>

    <div data-section="growth" data-label="增长、产出缺口与贝弗里奇">
      ${sectionHead('CBO 产出缺口、贝弗里奇曲线（UNRATE × JTSJOR）、V/U 松弛度与实务景气指标', 'growth', state.ranges.growth)}
      <div class="macro-grid">
        ${panel({ title: 'CBO 产出缺口与潜在增速', sub: `当前产出缺口 ${signed(outputGap.output_gap_pct, 2, '%')} · ${outputGap.stance_label || ''} · 实际 GDP 同比 ${isValue(outputGap.real_gdp_yoy) ? fmtNum(outputGap.real_gdp_yoy, 2) + '%' : '—'}`, body: chartDiv('output-gap', 'macro-chart--multiples') })}
        ${panel({ title: '贝弗里奇曲线（Beveridge Curve）', sub: laborSlack.beveridge?.shift_6m || '失业率 UNRATE × 职位空缺率 JTSJOR · 含 CBO NAIRU 参考线', actions: beveridgeControls, body: `${chartDiv('beveridge', 'macro-chart--cycle')}<p class="macro-panel-note">${esc(laborSlack.note || '')}</p>` })}
        ${panel({ title: '劳动力供需松弛度（V/U 与离职率）', sub: `V/U ${isValue(laborSlack.vu_ratio) ? fmtNum(laborSlack.vu_ratio, 2) + 'x' : '—'}（${laborSlack.tightness_label || ''}）· 主动离职率 ${isValue(laborSlack.quits_rate) ? fmtNum(laborSlack.quits_rate, 1) + '%' : '—'}`, body: chartDiv('labor-slack', 'macro-chart--multiples') })}
        ${panel({ title: '失业率、CBO NAIRU 与 Sahm 规则', sub: `失业率 ${isValue(labor.unrate) ? fmtNum(labor.unrate, 1) + '%' : '—'} · CBO 自然失业率 ${isValue(laborSlack.nrou) ? fmtNum(laborSlack.nrou, 2) + '%' : '—'} · 缺口 ${signed(laborSlack.unemployment_gap, 2, ' pp')}`, body: chartDiv('labor-levels', 'macro-chart--multiples') })}
        ${panel({ title: '全国活动指数与工业产出', sub: `CFNAI 3M ${signed(growth.cfnai_3m, 2)} · 工业产出同比 ${signed(growth.indpro_yoy, 2, '%')}（NBER 核心同步指标）`, body: chartDiv('cfnai-indpro', 'macro-chart--multiples') })}
        ${panel({ title: '实际 GDP 折年率与新屋许可', sub: `GDP SAAR ${signed(growth.gdp_saar, 2, '%')} · 新屋许可同比 ${signed(growth.permits_yoy, 1, '%')}`, body: chartDiv('gdp-permits', 'macro-chart--multiples') })}
        ${panel({ title: '非农就业流量（3M / 6M 均线）', sub: `月增量柱 · 3M 均值 ${fmtNum(labor.payroll_3m_avg, 0)}k · 6M 均值 ${fmtNum(labor.payroll_6m_avg, 0)}k`, body: chartDiv('payroll') })}
        ${panel({ title: '初请 / 续请失业金与黄金年龄就业率', sub: `25–54 岁就业率 ${isValue(labor.prime_epop) ? fmtNum(labor.prime_epop, 1) + '%' : '—'} · 实际薪资同比 ${signed(labor.real_wage_yoy, 2, ' pp')}`, body: chartDiv('claims-epop', 'macro-chart--multiples') })}
      </div>
    </div>

    <div data-section="credit" data-label="金融条件与信用">
      ${sectionHead('NFCI 周频金融条件与跨周期信用利差（bp · 含 NBER 衰退带）', 'credit', state.ranges.credit)}
      <div class="macro-grid">
        ${panel({ title: 'NFCI 金融条件指数', sub: `零轴为长期均值 · 4 周变化 ${signed(credit.nfci_change_4w, 2)}${isValue(credit.nfci_percentile) ? ` · 分位 P${fmtNum(credit.nfci_percentile, 0)}` : ''}`, body: chartDiv('nfci') })}
        ${panel({ title: '信用利差全景（IG / HY / Baa−10Y）', sub: "ICE BofA OAS（3Y）与 Moody's Baa−10Y（12Y）· 单位 bp", actions: '<a class="btn small ghost" href="#/liquidity">深入信用分层</a>', body: `${creditStats}${chartDiv('credit-oas')}` })}
        ${panel({ title: 'NFCI 三大分项与官方金融压力交叉核验', sub: '芝加哥联储风险 / 信用 / 杠杆分项 + 圣路易斯 STLFSI4 与 OFR FSI', actions: '<a class="btn small ghost" href="#/stability">金融稳定专题</a>', body: `${officialCreditStats}${chartDiv('nfci-decomp')}` })}
        ${panel({ title: '美联储超额债券溢价 EBP（Gilchrist-Zakrajšek）', sub: '从公司债利差中剥离违约预期后的纯风险偏好溢价（高于 +0.5 pp 提示信贷紧缩风险）', body: `${chartDiv('fed-ebp')}<p class="macro-panel-note">来源：Federal Reserve Board FEDS Notes（月频，截至 ${esc(fmtDate(ebpFeed.as_of))}）。正值越高代表信用市场风险厌恶越强。</p>` })}
      </div>
    </div>

    <div data-section="china" data-label="对 A 股传导">
      <div class="research-toolbar">
        <p><strong>观察区间</strong><span>主图、阶段柱图与统计表同步过滤 · 按美联储利率方向划分阶段</span></p>
        <div class="macro-control-pair">
          <div class="macro-mode" data-china-scale role="group" aria-label="纵轴口径">
            <button type="button" data-scale="log" class="active" aria-pressed="true">对数点位</button>
            <button type="button" data-scale="indexed" aria-pressed="false">起点 = 100</button>
          </div>
          <div class="macro-range" data-china-range role="group" aria-label="利率周期传导时间范围">
            <button type="button" data-years="all" class="active" aria-pressed="true">全部</button>
            <button type="button" data-years="10y" aria-pressed="false">近 10 年</button>
            <button type="button" data-years="5y" aria-pressed="false">近 5 年</button>
          </div>
        </div>
      </div>
      <section class="panel macro-panel macro-transmission">
        <div class="panel-head"><div class="panel-title">美联储利率周期 × A 股 <span class="sub" data-china-sub>上证指数 / 创业板指 / 科创50 · 左轴对数点位（倍频刻度），右轴政策利率中点</span></div><div class="panel-actions" data-transmission-asof></div></div>
        <div class="panel-body" data-transmission-body>
          <div class="signal-loading">正在加载 A 股指数与政策利率…</div>
        </div>
      </section>
    </div>

    </div>
    ${methodAudit(data)}
  </section>`;

  function paintChart(key, available, emptyTitle, emptyMessage, renderer) {
    const el = $(`[data-chart="${key}"]`, root);
    if (!el) return;
    charts.clear(el);
    if (!available) {
      el.innerHTML = ui.emptyState(emptyTitle, emptyMessage);
      return;
    }
    el.innerHTML = '';
    renderer(el);
  }

  function activeCycle() {
    const anchors = data.cycle?.anchors || {};
    return anchors[state.cycleAnchor] || data.cycle || {};
  }

  function renderCycleQuadrant() {
    const item = activeCycle();
    const inflLabel = item.inflation_label || (state.cycleAnchor === 'core_pce' ? '核心 PCE 同比' : '核心 CPI 同比');
    const fullTrail = item.trail || [];
    const trail = fullTrail.slice(-state.cycleMonths);
    const subEl = $('[data-cycle-sub]', root);
    if (subEl) subEl.textContent = `CFNAI 3M × ${inflLabel} · 近 ${trail.length || state.cycleMonths} 个月 · 亮线为近 6 个月方向`;
    const readingsEl = $('[data-cycle-readings]', root);
    if (readingsEl) {
      const mom = item.momentum || {};
      readingsEl.innerHTML = trail.length
        ? `<div><dt>当前环境</dt><dd>${esc(item.label || '—')}</dd></div>
           <div><dt>增长动能</dt><dd>${signed(item.current?.x, 2)}</dd></div>
           <div><dt>${esc(inflLabel)}</dt><dd>${isValue(item.current?.y) ? `${fmtNum(item.current.y, 2)}%` : '—'}</dd></div>
           <div><dt>3M 动量方向</dt><dd class="cycle-momentum-dd">${esc(mom.label || '—')}</dd></div>
           <div><dt>观测期</dt><dd>${esc(item.current?.date?.slice(0, 7) || '—')}</dd></div>`
        : '';
    }
    paintChart('cycle', trail.length > 0, '暂无周期轨迹', `CFNAI 3M 与${inflLabel}缺少共同月份。`, (el) => charts.macroQuadrant(el, {
      trail,
      current: item.current,
      thresholds: item.thresholds || {},
      inflationLabel: inflLabel,
    }));
  }

  function renderCycle() {
    const histories = {
      sahm: series.labor?.sahm,
      cfnai_3m: series.growth?.cfnai_3m,
      indpro_yoy: series.growth?.indpro_yoy,
      curve_10y3m: series.curve_spreads?.t10y3m,
      hy_oas: series.credit?.hy_oas_bp,
    };
    for (const [key, points] of Object.entries(histories)) {
      const el = $(`[data-watch="${key}"]`, root);
      if (!el || !hasPoints(points)) continue;
      const select = windowSelector([points], 2);
      charts.sparkline(el, select(points).map((point) => point.v), null);
    }
    renderCycleQuadrant();
  }

  function renderTaylor() {
    const scMeta = taylor.scenarios?.[state.rStar] || {};
    const scSeries = series.taylor?.scenarios?.[state.rStar] || {};
    const effrNow = taylor.current_rate;
    const balNow = scMeta.balanced;
    const t93Now = scMeta.taylor_1993;
    const gapBp = isValue(effrNow) && isValue(balNow) ? Math.round((effrNow - balNow) * 100) : null;
    const statsEl = $('[data-taylor-stats]', root);
    const t93LastDate = scSeries.taylor_1993?.at(-1)?.d;
    if (statsEl) {
      statsEl.innerHTML = [
        { label: '当前政策利率', value: isValue(effrNow) ? `${fmtNum(effrNow, 2)}%` : '—', sub: fmtDate(taylor.current_rate_as_of), isDate: true },
        { label: `平衡泰勒 (r*=${state.rStar}%)`, value: isValue(balNow) ? `${fmtNum(balNow, 2)}%` : '—', sub: `惯性规则 ${isValue(scMeta.inertial) ? fmtNum(scMeta.inertial, 2) + '%' : '—'}` },
        { label: 'Taylor (1993)', value: isValue(t93Now) ? `${fmtNum(t93Now, 2)}%` : '—', sub: t93LastDate ? `GDP 季频截至 ${t93LastDate.slice(0, 7)}` : '产出缺口权重 0.5' },
        { label: '政策立场缺口', value: isValue(gapBp) ? `${signed(gapBp, 0)} bp` : '—', sub: gapBp == null ? '—' : gapBp >= 25 ? '高于规则（偏紧）' : gapBp <= -25 ? '低于规则（偏松）' : '接近规则中性' },
      ].map((item) => `<div><dt>${esc(item.label)}</dt><dd>${esc(item.value)}</dd><dd class="macro-stat-date${item.isDate ? ' is-date' : ''}">${esc(item.sub)}</dd></div>`).join('');
    }
    const select = windowSelector([series.taylor?.fedfunds, scSeries.balanced, scSeries.taylor_1993], state.ranges.policy);
    const groups = [
      { name: '联邦基金利率', points: select(series.taylor?.fedfunds) },
      { name: `平衡泰勒 (r*=${state.rStar}%)`, points: select(scSeries.balanced) },
      { name: 'Taylor (1993)', points: select(scSeries.taylor_1993), dashed: true },
      { name: '惯性平滑规则', points: select(scSeries.inertial), dashed: true },
    ];
    paintChart('taylor-rules', groups.some((g) => hasPoints(g.points)), '暂无泰勒规则序列', '缺少核心 PCE、失业率或 CBO 基准数据。', (el) => charts.macroMultiLine(el, groups, {
      unit: '%', digits: 2, recessionSpans: spans,
    }));
  }

  function renderBridge() {
    const is13 = state.bridgeWindow === 13;
    const bridge = is13 ? (liquidity.bridge_13w || []) : (liquidity.bridge_4w || []);
    const netChange = is13 ? liquidity.net_liquidity_change_13w : liquidity.net_liquidity_change_4w;
    paintChart('liq-bridge', bridge.length > 0, '暂无流动性桥接数据', '共同周三资产负债表分项样本不足。', (el) => charts.liquidityBridgeChart(el, bridge, {
      netChange,
      netLabel: is13 ? '13 周净变化' : '4 周净变化',
    }));
  }

  function renderFomcTone() {
    const history = data.fomc?.tone_history || [];
    paintChart('fomc-tone', history.length > 0, '暂无 FOMC 词频历史', '最近官方声明暂未返回。', (el) => charts.fomcToneChart(el, history));
  }

  function renderPolicy() {
    renderTaylor();
    const corridor = series.policy_corridor || {};
    const liquiditySeries = series.liquidity || {};
    const select = windowSelector([
      corridor.target_upper, corridor.effective, series.taylor?.spread_2y_effr_bp,
      liquiditySeries.net_liquidity, liquiditySeries.reserves,
    ], state.ranges.policy);
    const mktGroups = [
      { name: '2Y − EFFR (bp)', points: select(series.taylor?.spread_2y_effr_bp) },
      { name: '1Y − EFFR (bp)', points: select(series.taylor?.spread_1y_effr_bp), dashed: true },
    ];
    paintChart('market-pricing', mktGroups.some((g) => hasPoints(g.points)), '暂无债市前段定价', '1Y/2Y 美债与 EFFR 共同交易日不足。', (el) => charts.macroMultiLine(el, mktGroups, {
      unit: ' bp', digits: 0, zeroShade: 'negative', recessionSpans: spans, references: [{ value: 0, label: '0 bp · 维持预期' }],
    }));
    const groups = [
      { name: '目标上限', points: select(corridor.target_upper), step: true },
      { name: '目标下限', points: select(corridor.target_lower), step: true, dashed: true },
      { name: 'EFFR', points: select(corridor.effective) },
      { name: 'SOFR', points: select(corridor.sofr), dashed: true },
    ];
    paintChart('corridor', groups.some((g) => hasPoints(g.points)), '暂无政策走廊数据', '目标上下限、EFFR 与 SOFR 暂不可用。', (el) => charts.macroMultiLine(el, groups, {
      unit: '%', digits: 2, recessionSpans: spans,
    }));
    const sofrSpread = select(corridor.sofr_iorb_bp || []);
    paintChart('sofr-spread', hasPoints(sofrSpread), '暂无 SOFR−IORB 利差', 'SOFR 与 IORB 缺少共同交易日观测。', (el) => charts.macroLine(el, sofrSpread, {
      name: 'SOFR − IORB', unit: ' bp', digits: 1, zeroShade: 'positive', references: [{ value: 0, label: '0 bp 警戒' }],
    }));
    renderBridge();
    const net = select(liquiditySeries.net_liquidity);
    const reserves = select(liquiditySeries.reserves);
    paintChart('liquidity', hasPoints(net) || hasPoints(reserves), '暂无净流动性与准备金样本', '共同周三代理与独立准备金核对在当前窗口均不可用。', (el) => charts.macroSmallMultiples(el, [
      { name: '净流动性代理（非官方）', points: net, unit: ' B', digits: 1, valueFormatter: (v) => fmtNum(v, 0) },
      { name: '银行准备金（独立核对）', points: reserves, unit: ' B', digits: 1, valueFormatter: (v) => fmtNum(v, 0) },
    ]));
    if (state.fomcTab === 'timeline') renderFomcTone();
  }

  function renderCurveChart() {
    const snapshots = curve.snapshots || {};
    const subEl = $('[data-curve-sub]', root);
    const statsEl = $('[data-curve-stats]', root);
    const hintEl = $('[data-curve-hint]', root);
    const fillStats = (items) => {
      if (!statsEl) return;
      statsEl.innerHTML = items.map((item) => `<div><dt>${esc(item.label)}</dt><dd>${esc(item.value)}</dd><dd class="macro-stat-date${item.sub ? '' : ' is-date'}">${item.sub ? esc(item.sub) : esc(fmtDate(item.asOf))}</dd></div>`).join('');
    };
    if (state.curveView === 'shifts') {
      const hKey = state.shiftHorizon;
      const shiftRows = curve.shifts_bp?.[hKey] || [];
      const hLabel = CURVE_HORIZON_OPTS.find(([k]) => k === hKey)?.[1] || hKey;
      const baseAsOf = snapshots[hKey]?.as_of || '';
      if (hintEl) hintEl.textContent = '单选基准';
      if (subEl) {
        subEl.textContent = `当前 ${fmtDate(curve.as_of)} 较 ${hLabel}${baseAsOf ? ` (${baseAsOf})` : ''} 各期限收益率变动 (bp)`;
      }
      const byTerm = new Map(shiftRows.map((r) => [r.term, r.shift_bp]));
      const d2 = byTerm.get('2Y');
      const d10 = byTerm.get('10Y');
      const d3m = byTerm.get('3M');
      const d30 = byTerm.get('30Y');
      const d10s2s = isValue(d10) && isValue(d2) ? Number(d10) - Number(d2) : null;
      const slopeDesc = !isValue(d10s2s) ? '—'
        : Math.abs(d10s2s) < 3 ? '近似平行移动'
        : d10s2s > 0 ? (Number(d10) >= 0 ? '熊陡 (Bear Steepener)' : '牛陡 (Bull Steepener)')
        : (Number(d2) >= 0 ? '熊平 (Bear Flattener)' : '牛平 (Bull Flattener)');
      fillStats([
        { label: `对比基准 (${hLabel})`, value: baseAsOf || '—', sub: `当前 ${fmtDate(curve.as_of)}` },
        { label: '2Y / 10Y 变动', value: `${isValue(d2) ? signed(d2, 0) : '—'} / ${isValue(d10) ? signed(d10, 0) : '—'} bp`, sub: '短端 vs 长端' },
        { label: '10s2s 斜率变动', value: isValue(d10s2s) ? `${signed(d10s2s, 0)} bp` : '—', sub: slopeDesc },
        { label: '3M / 30Y 变动', value: `${isValue(d3m) ? signed(d3m, 0) : '—'} / ${isValue(d30) ? signed(d30, 0) : '—'} bp`, sub: '曲线两端变化' },
      ]);
      paintChart('curve', shiftRows.some((r) => isValue(r.shift_bp)), '暂无曲线变动柱图', '所选对比时点缺少有效截面。', (el) => charts.yieldCurveShiftBars(el, shiftRows, hLabel, baseAsOf));
      return;
    }
    if (hintEl) hintEl.textContent = '多选叠加';
    const overlays = CURVE_HORIZON_OPTS
      .filter(([key]) => state.curveHorizons.has(key))
      .map(([key, label]) => ({
        key,
        shortLabel: label,
        asOf: snapshots[key]?.as_of || '',
        label: snapshots[key]?.as_of ? `${label} (${snapshots[key].as_of.slice(2, 10)})` : label,
        points: snapshots[key]?.points || [],
      }))
      .filter((item) => hasCurvePoints(item.points));
    if (subEl) {
      const overlayDesc = overlays.length
        ? `已叠加：${overlays.map((o) => `${o.shortLabel}${o.asOf ? ` (${o.asOf})` : ''}`).join(' · ')}`
        : '仅当前截面（点击下方时点按钮叠加对比）';
      subEl.textContent = `当前截面 ${fmtDate(curve.as_of)} · ${overlayDesc}`;
    }
    fillStats([
      { label: '21D 曲线形态', value: curve.regime?.label || '—', asOf: curve.regime?.as_of },
      { label: '63D 曲线形态', value: curve.regime_3m?.label || '—', asOf: curve.regime_3m?.as_of },
      { label: '2s5s10s 蝶式', value: isValue(curve.butterfly_2s5s10s?.current_bp) ? `${signed(curve.butterfly_2s5s10s.current_bp, 0)} bp` : '—', asOf: curve.butterfly_2s5s10s?.as_of },
      { label: '10Y−3M 分位', value: isValue(curve.spreads?.[1]?.percentile) ? `P${fmtNum(curve.spreads[1].percentile, 0)}` : '—', asOf: curve.spreads?.[1]?.as_of },
    ]);
    paintChart(
      'curve',
      hasCurvePoints(curve.current) || overlays.length > 0,
      '暂无收益率曲线截面',
      '当前与对比时点曲线均不可用；缺失期限不会插值。',
      (el) => charts.yieldCurve(el, curve.current || [], null, null, overlays),
    );
  }

  function renderRates() {
    renderCurveChart();
    const rates = series.rates || {};
    const spreads = series.curve_spreads || {};
    const fiscalSeries = series.fiscal || {};
    const select = windowSelector([
      rates.nominal10, rates.term_premium_10y, spreads.t10y3m, spreads.butterfly_2s5s10s, fiscalSeries.debt_to_gdp,
    ], state.ranges.rates);
    const tpGroups = [
      { name: '10Y 名义收益率', points: select(rates.nominal10) },
      { name: '预期短期利率路径', points: select(rates.expected_path_10y) },
      { name: '10Y 期限溢价 (Kim-Wright)', points: select(rates.term_premium_10y), dashed: true },
    ];
    paintChart('term-premium', tpGroups.some((g) => hasPoints(g.points)), '暂无期限溢价数据', 'THREEFYTP10 与 DGS10 共同交易日不足。', (el) => charts.macroMultiLine(el, tpGroups, {
      unit: '%', digits: 2, recessionSpans: spans, references: [{ value: 0, label: '0% 零溢价' }],
    }));
    const spreadGroups = [
      { name: '10Y−3M', points: select(spreads.t10y3m) },
      { name: '10Y−2Y', points: select(spreads.t10y2y) },
      { name: '30Y−5Y', points: select(spreads.t30y5y), dashed: true },
    ];
    paintChart('spreads', spreadGroups.some((g) => hasPoints(g.points)), '暂无期限利差数据', '共同交易日序列在当前窗口不可用。', (el) => charts.macroMultiLine(el, spreadGroups, {
      unit: ' pp', digits: 2, zeroShade: 'negative', recessionSpans: spans, references: [{ value: 0, label: '0 · 倒挂线' }],
    }));
    const butterfly = select(spreads.butterfly_2s5s10s);
    const realSlope = select(rates.real_slope_10s5s);
    paintChart('butterfly-real-slope', hasPoints(butterfly) || hasPoints(realSlope), '暂无蝶式与实际利率斜率', '样本不足。', (el) => charts.macroSmallMultiples(el, [
      { name: '2s5s10s 蝶式利差（bp · 腹部定价）', points: butterfly, unit: ' bp', digits: 0, references: [{ value: 0, label: '0 bp' }] },
      { name: '10Y − 5Y TIPS 实际斜率（pp）', points: realSlope, unit: ' pp', digits: 2, references: [{ value: 0, label: '0 pp' }] },
    ]));
    const rateGroups = [
      { name: '10Y 名义', shortName: '10Y名义', points: select(rates.nominal10) },
      { name: '10Y 实际', shortName: '10Y实际', points: select(rates.real10) },
      { name: '5Y 实际', shortName: '5Y实际', points: select(rates.real5), dashed: true },
      { name: '10Y 盈亏平衡', shortName: '10Y BE', points: select(rates.breakeven) },
      { name: '5y5y 远期通胀', shortName: '5y5y', points: select(rates.forward5y5y), dashed: true },
    ];
    paintChart('real-rates', rateGroups.some((g) => hasPoints(g.points)), '暂无利率分解数据', '样本不足。', (el) => charts.macroMultiLine(el, rateGroups, {
      unit: '%', digits: 2, recessionSpans: spans,
    }));
    const debt = select(fiscalSeries.debt_to_gdp);
    const deficit = select(fiscalSeries.deficit_to_gdp);
    paintChart('fiscal', hasPoints(debt) || hasPoints(deficit), '暂无联邦财政数据', 'GFDEGDQ188S 与 FYFSGDA188S 在当前窗口不可用。', (el) => charts.macroSmallMultiples(el, [
      { name: '联邦总债务占 GDP（%）', points: debt, unit: '%', digits: 1, references: [{ value: 100, label: '100% GDP' }] },
      { name: '联邦财政盈余/赤字占 GDP（%）', points: deficit, unit: '%', digits: 1, references: [{ value: -3, label: '−3% 参考' }] },
    ]));
  }

  function renderInflation() {
    const inflSeries = series.inflation || {};
    const laborSeries = series.labor || {};
    const pulseRows = infl.pulse || [];
    paintChart('inflation-pulse', pulseRows.length > 0, '暂无通胀脉冲', '核心 PCE 与 CPI 多周期年化样本不足。', (el) => charts.inflationPulseChart(el, pulseRows));

    const select = windowSelector([
      inflSeries.core_pce_yoy, inflSeries.core_cpi_yoy, inflSeries.cpi_yoy,
      inflSeries.core_services_yoy, inflSeries.sticky_core_cpi, laborSeries.wage_yoy,
    ], state.ranges.inflation);
    const modeMap = {
      yoy: [
        { name: '核心 PCE 同比', points: select(inflSeries.core_pce_yoy) },
        { name: '核心 CPI 同比', points: select(inflSeries.core_cpi_yoy) },
        { name: '整体 CPI 同比', points: select(inflSeries.cpi_yoy), dashed: true },
      ],
      ann3: [
        { name: '核心 PCE 3M 年化', points: select(inflSeries.core_pce_3m_annualized) },
        { name: '核心 CPI 3M 年化', points: select(inflSeries.core_cpi_3m_annualized) },
        { name: '整体 CPI 3M 年化', points: select(inflSeries.cpi_3m_annualized), dashed: true },
      ],
      ann6: [
        { name: '核心 PCE 6M 年化', points: select(inflSeries.core_pce_6m_annualized) },
        { name: '核心 CPI 6M 年化', points: select(inflSeries.core_cpi_6m_annualized) },
        { name: '整体 CPI 6M 年化', points: select(inflSeries.cpi_6m_annualized), dashed: true },
      ],
    };
    const trendGroups = modeMap[state.inflationMode] || modeMap.yoy;
    paintChart('inflation', trendGroups.some((g) => hasPoints(g.points)), '暂无通胀趋势序列', '当前区间通胀同比或年化样本不足。', (el) => charts.macroMultiLine(el, trendGroups, {
      unit: '%', digits: 2, recessionSpans: spans, references: [{ value: 2, label: '2.0% 目标' }],
    }));

    const structGroups = [
      { name: '核心服务 (ex-能源)', points: select(inflSeries.core_services_yoy) },
      { name: '住房分项 Shelter', points: select(inflSeries.shelter_yoy) },
      { name: '核心商品 Core Goods', points: select(inflSeries.core_goods_yoy) },
      { name: '亚特兰大粘性 CPI', points: select(inflSeries.sticky_core_cpi), dashed: true },
    ];
    paintChart('infl-structure', structGroups.some((g) => hasPoints(g.points)), '暂无通胀结构拆解', '核心商品/核心服务/粘性 CPI 样本不足。', (el) => charts.macroMultiLine(el, structGroups, {
      unit: '%', digits: 2, recessionSpans: spans, references: [{ value: 2, label: '2.0%' }, { value: 0, label: '0%' }],
    }));

    const wage = select(laborSeries.wage_yoy);
    const services = select(inflSeries.core_services_yoy);
    const wedge = select(inflSeries.core_wedge);
    paintChart('wage-infl-wedge', hasPoints(wage) || hasPoints(wedge), '暂无薪资与楔差样本', '时薪或核心通胀楔差暂不可用。', (el) => charts.macroSmallMultiples(el, [
      {
        name: '私营时薪同比 vs 核心服务通胀（%）',
        seriesName: '私营时薪同比',
        points: wage,
        unit: '%',
        digits: 2,
        extraLines: [{ name: '核心服务同比', points: services, dashed: true }],
      },
      {
        name: '核心 CPI − 核心 PCE 楔差（pp）',
        seriesName: '核心 CPI−PCE',
        points: wedge,
        unit: ' pp',
        digits: 2,
        references: [{ value: 0, label: '0 pp' }],
      },
    ]));

    const offSeries = series.official || {};
    const offInflGroups = [
      { name: '达拉斯截尾 PCE', points: select(offSeries.dallas_trimmed_pce) },
      { name: '克利夫兰中位数 CPI', points: select(offSeries.cleveland_median_cpi) },
      { name: '16% 截尾 CPI', points: select(offSeries.cleveland_trimmed_cpi), dashed: true },
      { name: '核心 PCE 同比', points: select(inflSeries.core_pce_yoy), dashed: true },
    ];
    paintChart('official-infl', offInflGroups.some((g) => hasPoints(g.points)), '暂无央行趋势通胀数据', '达拉斯/克利夫兰联储通胀序列暂不可用。', (el) => charts.macroMultiLine(el, offInflGroups, {
      unit: '%', digits: 2, recessionSpans: spans, references: [{ value: 2, label: '2.0% 目标' }],
    }));

    const expGroups = [
      { name: '克利夫兰 1Y 模型', points: select(offSeries.cleveland_exp_1y) },
      { name: '密歇根 1Y 家庭预期', points: select(offSeries.michigan_1y) },
      { name: '市场 5y5y 远期', points: select(series.rates?.forward5y5y), dashed: true },
    ];
    paintChart('official-exp', expGroups.some((g) => hasPoints(g.points)), '暂无通胀预期数据', '克利夫兰/密歇根通胀预期暂不可用。', (el) => charts.macroMultiLine(el, expGroups, {
      unit: '%', digits: 2, recessionSpans: spans, references: [{ value: 2, label: '2.0%' }],
    }));
  }

  function renderBeveridge() {
    const fullTrail = laborSlack.beveridge?.trail || [];
    const trail = fullTrail.slice(-state.beveridgeMonths);
    paintChart('beveridge', trail.length > 0, '暂无贝弗里奇曲线', 'UNRATE 与 JOLTS 职位空缺率缺少共同月份。', (el) => charts.beveridgeCurve(el, {
      trail,
      current: laborSlack.beveridge?.current,
      nrou: laborSlack.nrou,
    }));
  }

  function renderGrowth() {
    const growthSeries = series.growth || {};
    const laborSeries = series.labor || {};
    const select = windowSelector([
      growthSeries.output_gap, growthSeries.cfnai_3m, growthSeries.gdp_saar,
      laborSeries.unrate, laborSeries.payroll_change, laborSeries.vu_ratio, laborSeries.claims_4wk,
    ], state.ranges.growth);

    const outGap = select(growthSeries.output_gap);
    const realGdpYoy = select(growthSeries.real_gdp_yoy);
    const potGdpYoy = select(growthSeries.potential_gdp_yoy);
    paintChart('output-gap', hasPoints(outGap) || hasPoints(realGdpYoy), '暂无 CBO 产出缺口', 'GDPC1 与 GDPPOT 共同季度样本不足。', (el) => charts.macroSmallMultiples(el, [
      { name: 'CBO 产出缺口（实际/潜在 − 1，%）', seriesName: '产出缺口', points: outGap, unit: '%', digits: 2, references: [{ value: 0, label: '0% 潜在均衡' }] },
      { name: '实际 GDP 同比 vs CBO 潜在增速（%）', seriesName: '实际 GDP 同比', points: realGdpYoy, unit: '%', digits: 2, extraLines: [{ name: 'CBO 潜在增速', points: potGdpYoy, dashed: true }] },
    ]));

    renderBeveridge();

    const vu = select(laborSeries.vu_ratio);
    const quits = select(laborSeries.quits_rate);
    paintChart('labor-slack', hasPoints(vu) || hasPoints(quits), '暂无 JOLTS 松弛度', 'V/U 或离职率样本不足。', (el) => charts.macroSmallMultiples(el, [
      { name: '职位空缺 / 失业人数（V/U 比值）', seriesName: 'V/U 比值', points: vu, unit: 'x', digits: 2, references: [{ value: 1.0, label: '1.0 均衡' }, { value: 1.2, label: '1.2 偏紧' }] },
      { name: '主动离职率 Quits Rate（%）', seriesName: '主动离职率', points: quits, unit: '%', digits: 1, references: [{ value: 2.3, label: '2.3% 疫前均值' }] },
    ]));

    const unrate = select(laborSeries.unrate);
    const nrou = select(laborSeries.nrou);
    const sahm = select(laborSeries.sahm);
    paintChart('labor-levels', hasPoints(unrate) || hasPoints(sahm), '暂无失业率与 Sahm 数据', 'UNRATE 或 SAHMREALTIME 在当前窗口不可用。', (el) => charts.macroSmallMultiples(el, [
      { name: '失业率 UNRATE vs CBO 自然失业率 NAIRU（%）', seriesName: '失业率', points: unrate, unit: '%', digits: 1, extraLines: [{ name: 'CBO NAIRU', points: nrou, dashed: true }] },
      { name: '官方 Sahm 衰退指标（pp）', seriesName: 'Sahm 规则', points: sahm, unit: ' pp', digits: 2, references: [{ value: 0.5, label: '0.50 触发线' }] },
    ]));

    const cfnai = select(growthSeries.cfnai_3m);
    const indpro = select(growthSeries.indpro_yoy);
    paintChart('cfnai-indpro', hasPoints(cfnai) || hasPoints(indpro), '暂无增长活动数据', 'CFNAI 3M 与工业产出同比在当前窗口不可用。', (el) => charts.macroSmallMultiples(el, [
      { name: 'CFNAI 3M（官方全国活动 3M 均值）', seriesName: 'CFNAI 3M', points: cfnai, unit: '', digits: 2, references: [{ value: 0, label: '0 趋势' }, { value: -0.7, label: '−0.70' }] },
      { name: '工业产出同比 INDPRO（%）', seriesName: '工业产出同比', points: indpro, unit: '%', digits: 2, references: [{ value: 0, label: '0%' }] },
    ]));

    const gdp = select(growthSeries.gdp_saar);
    const permits = select(growthSeries.permits_yoy);
    paintChart('gdp-permits', hasPoints(gdp) || hasPoints(permits), '暂无 GDP 与新屋许可', '季度 GDP 与新屋许可同比样本不足。', (el) => charts.macroSmallMultiples(el, [
      { name: '实际 GDP 季度环比折年率 SAAR（%）', seriesName: '实际 GDP SAAR', points: gdp, unit: '%', digits: 1, references: [{ value: 0, label: '0%' }] },
      { name: '新屋许可同比 PERMIT（%）', seriesName: '新屋许可同比', points: permits, unit: '%', digits: 1, references: [{ value: 0, label: '0%' }] },
    ]));

    const pay = select(laborSeries.payroll_change);
    const pay3m = select(laborSeries.payroll_3m_avg);
    const pay6m = select(laborSeries.payroll_6m_avg);
    paintChart('payroll', hasPoints(pay), '暂无非农就业数据', '非农月增量在当前窗口不可用。', (el) => charts.macroBarLine(
      el,
      { name: '非农月增量', points: pay, signed: true },
      [
        { name: '3M 均值', points: pay3m },
        { name: '6M 均值', points: pay6m, dashed: true },
      ],
      { unit: 'k', digits: 0, references: [{ value: 100, label: '100k 均衡参考' }] },
    ));

    const claims = select(laborSeries.claims_4wk);
    const contClaims = select(laborSeries.continued_claims_4wk);
    const epop = select(laborSeries.prime_epop);
    paintChart('claims-epop', hasPoints(claims) || hasPoints(epop), '暂无失业金与就业率', '初请/续请或 25–54 岁就业率样本不足。', (el) => charts.macroSmallMultiples(el, [
      { name: '初请失业金 4W 均值（千人）', seriesName: '初请 4W', points: claims.map((p) => ({ d: p.d, v: isValue(p.v) ? Number(p.v) / 1000 : null })), unit: 'k', digits: 0 },
      { name: '续请失业金 4W 均值（千人）', seriesName: '续请 4W', points: contClaims.map((p) => ({ d: p.d, v: isValue(p.v) ? Number(p.v) / 1000 : null })), unit: 'k', digits: 0 },
      { name: '黄金年龄 25–54 岁就业率（%）', seriesName: '25–54 就业率', points: epop, unit: '%', digits: 1 },
    ]));
  }

  function renderCredit() {
    const creditSeries = series.credit || {};
    const select = windowSelector([
      creditSeries.nfci, creditSeries.ig_oas_bp, creditSeries.hy_oas_bp, creditSeries.baa10y_bp,
    ], state.ranges.credit);
    const nfci = select(creditSeries.nfci);
    paintChart('nfci', hasPoints(nfci), '暂无 NFCI 金融条件', '周频 NFCI 在当前窗口不可用。', (el) => charts.macroLine(el, nfci, {
      name: 'NFCI 金融条件', unit: '', digits: 2, zeroShade: 'positive', recessionSpans: spans,
      references: [{ value: 0, label: '0 · 长期均值（上方偏紧）' }],
    }));
    const oasGroups = [
      { name: '高收益 HY OAS', points: select(creditSeries.hy_oas_bp) },
      { name: "Moody's Baa−10Y", points: select(creditSeries.baa10y_bp) },
      { name: '投资级 IG OAS', points: select(creditSeries.ig_oas_bp), dashed: true },
    ];
    paintChart('credit-oas', oasGroups.some((g) => hasPoints(g.points)), '暂无信用利差数据', 'IG / HY OAS 与 Moody\'s Baa−10Y 暂不可用。', (el) => charts.macroMultiLine(el, oasGroups, {
      unit: ' bp', digits: 0, recessionSpans: spans,
    }));

    const offSeries = series.official || {};
    const nfciSubGroups = [
      { name: 'NFCI 风险分项', points: select(offSeries.nfci_risk) },
      { name: 'NFCI 信用分项', points: select(offSeries.nfci_credit) },
      { name: 'NFCI 杠杆分项', points: select(offSeries.nfci_leverage), dashed: true },
      { name: '圣路易斯 STLFSI4', points: select(offSeries.stlfsi4), dashed: true },
    ];
    paintChart('nfci-decomp', nfciSubGroups.some((g) => hasPoints(g.points)), '暂无 NFCI 分项', '芝加哥联储子指数暂不可用。', (el) => charts.macroMultiLine(el, nfciSubGroups, {
      unit: '', digits: 2, recessionSpans: spans, references: [{ value: 0, label: '0 均值' }],
    }));

    const ebpPts = (ebpFeed.series || []).map((r) => ({ d: r.d, v: r.ebp }));
    const gzPts = (ebpFeed.series || []).map((r) => ({ d: r.d, v: r.gz_spread }));
    const selectEbp = windowSelector([ebpPts, gzPts], state.ranges.credit);
    const ebpGroups = [
      { name: '超额债券溢价 EBP (pp)', points: selectEbp(ebpPts) },
      { name: 'GZ 信用利差 (%)', points: selectEbp(gzPts), dashed: true },
    ];
    paintChart('fed-ebp', ebpGroups.some((g) => hasPoints(g.points)), '暂无 Fed EBP 数据', '美联储 Board EBP CSV 暂不可用。', (el) => charts.macroMultiLine(el, ebpGroups, {
      unit: '%', digits: 2, recessionSpans: spans, references: [{ value: 0, label: '0 pp' }, { value: 0.5, label: '+0.5 pp 警戒' }],
    }));
  }

  let chinaRange = 'all';
  let chinaScale = 'log';
  let chinaPayload = null;
  let chinaLoading = false;

  function chinaFilteredSegments(payload) {
    const all = payload?.segments || [];
    if (chinaRange === 'all' || !payload?.as_of) return all;
    const years = chinaRange === '5y' ? 5 : 10;
    const cutoff = `${Number(String(payload.as_of).slice(0, 4)) - years}${String(payload.as_of).slice(4)}`;
    return all.filter((seg) => seg.end >= cutoff);
  }

  function transmissionStats(payload, visibleSegments) {
    const indexes = payload?.indexes || [];
    const segments = visibleSegments || payload?.segments || [];
    const stats = payload?.stats || {};
    if (!indexes.length || !segments.length) return '';
    const heads = indexes.map((item) => `<th>${esc(item.label)}</th>`).join('');
    const horizon = stats.post_decision_horizon || 20;
    const summaryDefs = [
      { label: '全区间加息月均收益', sub: '自然月算术平均', map: stats.hike_monthly || {}, digits: 2 },
      { label: '全区间降息月均收益', sub: '自然月算术平均', map: stats.cut_monthly || {}, digits: 2 },
      { label: `决议后 ${horizon} 交易日均值`, sub: '仅计各指数上市后变动日', map: stats.post_decision_20d || {}, digits: 2, samples: stats.post_decision_samples || {} },
    ];
    const summaryRows = summaryDefs.map((row) => `<tr class="transmission-summary-row">
      <th scope="row">${esc(row.label)} <small>${esc(row.sub)}</small></th>
      ${indexes.map((item) => {
        const val = row.map?.[item.id];
        const n = row.samples?.[item.id];
        const cls = isValue(val) ? (Number(val) > 0 ? 'pos' : Number(val) < 0 ? 'neg' : '') : '';
        return `<td class="${cls}">${isValue(val) ? signed(val, row.digits, '%') : '—'}${isValue(n) && n > 0 ? ` <small class="tx-n">(${n}次)</small>` : ''}</td>`;
      }).join('')}
    </tr>`).join('');
    const segRows = segments.map((row) => `<tr>
      <th scope="row">${esc(row.label)} <small>${esc(row.range)}</small></th>
      ${indexes.map((item) => {
        const val = row.returns?.[item.id];
        const cls = isValue(val) ? (Number(val) > 0 ? 'pos' : Number(val) < 0 ? 'neg' : '') : '';
        return `<td class="${cls}">${isValue(val) ? signed(val, 1, '%') : '—'}</td>`;
      }).join('')}
    </tr>`).join('');
    return `<div class="transmission-scroll"><table class="transmission-stats">
      <thead><tr><th>美联储政策周期 / 统计维度</th>${heads}</tr></thead>
      <tbody>${summaryRows}${segRows}</tbody>
    </table></div>`;
  }

  function paintChina() {
    const host = $('[data-transmission-body]', root);
    if (!host || !chinaPayload) return;
    charts.clear($('[data-chart="china-main"]', host));
    charts.clear($('[data-chart="china-bars"]', host));
    const asOfHost = $('[data-transmission-asof]', root);
    if (asOfHost) asOfHost.innerHTML = asOfBadge(chinaPayload.as_of, '截至');
    const subEl = $('[data-china-sub]', root);
    if (subEl) {
      subEl.textContent = chinaScale === 'indexed'
        ? '上证指数 / 创业板指 / 科创50 · 左轴以区间首日归一化为 100，右轴政策利率中点'
        : '上证指数 / 创业板指 / 科创50 · 左轴对数点位（倍频刻度），右轴政策利率中点';
    }
    const visibleSegments = chinaFilteredSegments(chinaPayload);
    const rangeTag = chinaRange === '5y' ? '近 5 年阶段' : chinaRange === '10y' ? '近 10 年阶段' : '全周期阶段';
    host.innerHTML = `
      <div class="chart macro-chart--transmission" data-chart="china-main"></div>
      <div class="chart-subhead">各政策周期阶段累计收益对比（${rangeTag}）<span>单位 % · 科创50 仅列上市后（2019-12-31 起）周期</span></div>
      <div class="chart macro-chart--transmission-bars" data-chart="china-bars"></div>
      ${transmissionStats(chinaPayload, visibleSegments)}
      <p class="transmission-sample">${esc(chinaPayload.note || '阶段按联邦基金目标区间变动方向划分，仅作跨市场对照观察。')}</p>`;
    const mainEl = $('[data-chart="china-main"]', host);
    const barsEl = $('[data-chart="china-bars"]', host);
    if (!charts.chinaTransmission(mainEl, chinaPayload, { range: chinaRange, scale: chinaScale })) {
      mainEl.innerHTML = ui.emptyState('暂无利率周期叠加图', 'A 股指数或美联储利率历史样本不足。');
    }
    if (!charts.chinaCycleBars(barsEl, chinaPayload, { segments: visibleSegments })) {
      barsEl.innerHTML = ui.emptyState('暂无分阶段回报对比', '周期区间样本不足。');
    }
  }

  async function loadChina() {
    if (chinaPayload) { paintChina(); return; }
    if (chinaLoading) return;
    chinaLoading = true;
    const host = $('[data-transmission-body]', root);
    if (host) host.innerHTML = ui.loadingInline('正在加载 A 股主要指数与美联储政策周期…');
    try {
      const payload = await api.get('/api/macro/china-transmission', { signal, timeout: 35000 });
      if (state.disposed || !isActive()) return;
      chinaPayload = payload;
      paintChina();
    } catch (error) {
      if (error?.name === 'AbortError' || state.disposed) return;
      if (host) {
        host.innerHTML = `${ui.errorPanel(error.message || '跨市场传导数据加载失败')}<div class="macro-retry"><button type="button" class="btn small" data-transmission-retry>重试加载</button></div>`;
      }
    } finally {
      chinaLoading = false;
    }
  }

  function renderZone(zone) {
    if (zone === 'cycle') renderCycle();
    else if (zone === 'policy') renderPolicy();
    else if (zone === 'rates') renderRates();
    else if (zone === 'inflation') renderInflation();
    else if (zone === 'growth') renderGrowth();
    else if (zone === 'credit') renderCredit();
    else if (zone === 'china') loadChina();
  }

  bindSections(root, params.section, (sectionKey, _panel, firstVisit) => {
    if (firstVisit) renderZone(sectionKey);
    else charts.resizeAll();
  });

  function cardDetail(id) {
    const card = sourceCards.get(id) || {};
    const cfg = CARD_CONFIG.find((item) => item.id === id) || { label: id, digits: 2, frequency: '' };
    const baseTail = {
      CFNAIMA3: {
        subtitle: '芝加哥联储全国活动指数（85 项月度经济指标加权主成分）· 0 为趋势增速',
        stats: [
          { label: '当前 3M 均值', value: signed(card.value, 2), sub: `观测 ${fmtDate(card.as_of)}` },
          { label: 'CBO 产出缺口', value: isValue(outputGap.output_gap_pct) ? signed(outputGap.output_gap_pct, 2, '%') : '—', sub: outputGap.stance_label || '实际 vs 潜在 GDP' },
          { label: '工业产出同比', value: isValue(growth.indpro_yoy) ? signed(growth.indpro_yoy, 2, '%') : '—', sub: 'NBER 核心同步指标' },
          { label: '12 年历史分位', value: isValue(card.percentile) ? `P${fmtNum(card.percentile, 0)}` : '—', sub: '−0.70 为历史衰退参考' },
        ],
        points: series.growth?.cfnai_3m,
        unit: '',
        digits: 2,
        refs: [{ value: 0, label: '0 趋势' }, { value: -0.7, label: '−0.70 警戒' }],
        note: 'CFNAI 3M 连续跌破 −0.70 在历史上常对应经济衰退起点，需结合工业产出与 Sahm 规则交叉核对。',
      },
      PCEPILFE: {
        subtitle: '美联储货币政策核心通胀目标锚（剔除食品与能源）· 长期对称目标 2.0%',
        stats: [
          { label: '核心 PCE 同比', value: isValue(infl.core_pce_yoy) ? `${fmtNum(infl.core_pce_yoy, 2)}%` : '—', sub: `偏离 2%：${signed(infl.core_pce_vs_target, 2, ' pp')}` },
          { label: '3M / 6M 年化', value: `${fmtNum(infl.core_pce_3m_annualized, 2)}% / ${fmtNum(infl.core_pce_6m_annualized, 2)}%`, sub: '高频趋势动能' },
          { label: '亚特兰大粘性 CPI', value: isValue(inflStruct.sticky_core_cpi) ? `${fmtNum(inflStruct.sticky_core_cpi, 2)}%` : '—', sub: '慢变篮子通胀压力' },
          { label: '下一次 BEA 发布', value: state.pceRelease?.next_date ? fmtDate(state.pceRelease.next_date) : '查询中…', sub: state.pceRelease?.label || 'Personal Income & Outlays' },
        ],
        points: series.inflation?.core_pce_yoy,
        unit: '%',
        digits: 2,
        refs: [{ value: 2, label: '2.0% 目标' }],
        note: '核心 PCE 权重每期动态调整，住房权重低于核心 CPI，医疗服务覆盖雇主与政府支付部分，是美联储 FOMC SEP 预测锚。',
      },
      UNRATE: {
        subtitle: '家庭调查失业率（CPS）· 结合 CBO 自然失业率 NAIRU、Sahm 规则与 JOLTS 评估松弛度',
        stats: [
          { label: '失业率 / CBO NAIRU', value: `${fmtNum(labor.unrate, 1)}% / ${fmtNum(laborSlack.nrou, 2)}%`, sub: `缺口 ${signed(laborSlack.unemployment_gap, 2, ' pp')}` },
          { label: '官方 Sahm 指标', value: isValue(labor.sahm) ? `${fmtNum(labor.sahm, 2)} pp` : '—', sub: '≥ 0.50 pp 触发历史警示' },
          { label: 'JOLTS V/U 比值', value: isValue(laborSlack.vu_ratio) ? `${fmtNum(laborSlack.vu_ratio, 2)}x` : '—', sub: laborSlack.tightness_label || '空缺/失业人数' },
          { label: '非农 3M 均增量', value: isValue(labor.payroll_3m_avg) ? `${fmtNum(labor.payroll_3m_avg, 0)}k` : '—', sub: `25–54 就业率 ${fmtNum(labor.prime_epop, 1)}%` },
        ],
        points: series.labor?.unrate,
        unit: '%',
        digits: 1,
        refs: isValue(laborSlack.nrou) ? [{ value: Number(laborSlack.nrou), label: `NAIRU ${fmtNum(laborSlack.nrou, 1)}%` }] : [],
        note: '贝弗里奇曲线陡峭段中，职位空缺率（JTSJOR）回落可先于失业率抬升缓和通胀压力；若跌破均衡点则失业率非线性加速。',
      },
      DFEDTARU: {
        subtitle: 'FOMC 联邦基金利率目标区间与泰勒规则（r*=1.0% 平衡法）政策立场对照',
        stats: [
          { label: '目标区间', value: policyRange, sub: `EFFR ${fmtNum(policy.effective, 2)}%` },
          { label: '平衡泰勒 (r*=1.0%)', value: isValue(taylor.scenarios?.['1.0']?.balanced) ? `${fmtNum(taylor.scenarios['1.0'].balanced, 2)}%` : '—', sub: taylor.stance_label || '—' },
          { label: '实际政策利率', value: isValue(taylor.ex_post_real_rate) ? `${signed(taylor.ex_post_real_rate, 2)}%` : '—', sub: 'EFFR − 核心 PCE 同比' },
          { label: '2Y − EFFR 定价', value: isValue(mktPrice.spread_2y_effr_bp) ? `${signed(mktPrice.spread_2y_effr_bp, 0)} bp` : '—', sub: isValue(mktPrice.implied_2y_cuts_25bp) ? `隐含 ${signed(mktPrice.implied_2y_cuts_25bp, 1)} 次 25bp` : '' },
        ],
        points: series.policy_corridor?.effective,
        unit: '%',
        digits: 2,
        refs: [],
        note: '目标区间上下限通过 IORB 与 ON RRP 构成地板体系；SOFR − IORB 利差用于监控准备金稀缺与回购摩擦。',
      },
      DFII10: {
        subtitle: '10 年期 TIPS 实际收益率 · 金融资产贴现率核心锚（名义 = 实际 + 盈亏平衡）',
        stats: [
          { label: '10Y TIPS 实际利率', value: isValue(realRates.real10) ? `${fmtNum(realRates.real10, 2)}%` : '—', sub: `观测 ${fmtDate(realRates.as_of?.real10)}` },
          { label: '10Y 名义 / 盈亏平衡', value: `${fmtNum(realRates.nominal10, 2)}% / ${fmtNum(realRates.breakeven, 2)}%`, sub: `5y5y 远期 ${fmtNum(realRates.forward_5y5y, 2)}%` },
          { label: '10Y 期限溢价', value: isValue(tp.term_premium_10y) ? `${signed(tp.term_premium_10y, 2)}%` : '—', sub: tp.driver_1m || 'Kim-Wright 模型' },
          { label: '10s5s 实际斜率', value: isValue(realRates.real_slope_10s5s) ? `${signed(realRates.real_slope_10s5s, 2)} pp` : '—', sub: '10Y TIPS − 5Y TIPS' },
        ],
        points: series.rates?.real10,
        unit: '%',
        digits: 2,
        refs: [{ value: 0, label: '0% 零实际利率' }],
        note: '实际利率上行会同步压缩长久期成长股估值与黄金相对吸引力；结合 Kim-Wright 期限溢价可区分增长预期与财政供给冲击。',
      },
      NFCI: {
        subtitle: '芝加哥联储全国金融条件指数（105 项货币/债市/股市指标）· 零轴上方代表偏紧',
        stats: [
          { label: '当前 NFCI', value: signed(card.value, 2), sub: `4 周变化 ${signed(credit.nfci_change_4w, 2)}` },
          { label: '12 年历史分位', value: isValue(credit.nfci_percentile) ? `P${fmtNum(credit.nfci_percentile, 0)}` : '—', sub: '高于 0 紧于历史均值' },
          { label: '高收益 HY OAS', value: isValue(creditSpreads.hy?.current_bp) ? `${fmtNum(creditSpreads.hy.current_bp, 0)} bp` : '—', sub: `IG OAS ${fmtNum(creditSpreads.ig?.current_bp, 0)} bp` },
          { label: 'HY − IG 信用分层', value: isValue(creditSpreads.hy_ig?.current_bp) ? `${fmtNum(creditSpreads.hy_ig.current_bp, 0)} bp` : '—', sub: "Moody's Baa−10Y " + (isValue(creditSpreads.baa10y?.current_bp) ? `${fmtNum(creditSpreads.baa10y.current_bp, 0)}bp` : '—') },
        ],
        points: series.credit?.nfci,
        unit: '',
        digits: 2,
        refs: [{ value: 0, label: '0 · 长期均值' }],
        note: 'NFCI 为周频金融系统综合松紧度，正值表示金融条件严于历史平均水平；可与信用利差和流动性准备金联合交叉确认。',
      },
    }[id];
    return baseTail ? { label: cfg.label, id, ...baseTail } : null;
  }

  function paintCardDetail(id) {
    const drawer = $('[data-card-drawer]', root);
    if (!drawer) return;
    const detail = cardDetail(id);
    if (!detail) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    drawer.innerHTML = `<div class="macro-card-drawer-head">
        <div>
          <h3>${esc(detail.label)} <small style="color:var(--text-mute);font-family:var(--numeric);font-size:12px;font-weight:450">${esc(detail.id)}</small></h3>
          <p>${esc(detail.subtitle)}</p>
        </div>
        <button type="button" class="btn small ghost" data-drawer-close>收起详情</button>
      </div>
      <div class="macro-detail-grid">
        <div class="macro-detail-stats">${detail.stats.map((s) => `<div><span>${esc(s.label)}</span><b>${esc(s.value)}</b><em>${esc(s.sub || '')}</em></div>`).join('')}</div>
        <div class="chart macro-detail-chart" data-chart="card-detail"></div>
      </div>
      <p class="macro-detail-note">${esc(detail.note)}</p>`;
    const chartEl = $('[data-chart="card-detail"]', drawer);
    const select = windowSelector([detail.points], 10);
    const pts = select(detail.points);
    paintChart('card-detail', hasPoints(pts), '暂无历史序列', '该指标历史样本暂不可用。', (el) => charts.macroLine(el, pts, {
      name: detail.label, unit: detail.unit, digits: detail.digits, references: detail.refs, recessionSpans: spans,
    }));
  }

  async function setOpenCard(id) {
    const next = state.openCard === id ? '' : id;
    state.openCard = next;
    $$('[data-macro-card]', root).forEach((btn) => {
      const on = btn.dataset.macroCard === next;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-expanded', String(on));
    });
    const drawer = $('[data-card-drawer]', root);
    if (!next) {
      charts.clear($('[data-chart="card-detail"]', drawer));
      if (drawer) drawer.hidden = true;
      return;
    }
    paintCardDetail(next);
    if (next === 'PCEPILFE' && !state.pceRelease) {
      try {
        const rel = await api.get('/api/macro/pce-release', { signal, timeout: 10000 });
        if (!state.disposed && isActive()) {
          state.pceRelease = rel || { next_date: null, label: '官方日程暂未返回' };
          if (state.openCard === 'PCEPILFE') paintCardDetail('PCEPILFE');
        }
      } catch {
        if (!state.disposed) {
          state.pceRelease = { next_date: null, label: 'BEA 日程暂不可用' };
          if (state.openCard === 'PCEPILFE') paintCardDetail('PCEPILFE');
        }
      }
    }
  }

  function syncActiveGroup(buttons, activeEl) {
    buttons.forEach((btn) => {
      const on = btn === activeEl;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function syncCurveChips() {
    $$('[data-curve-horizon]', root).forEach((btn) => {
      const key = btn.dataset.curveHorizon;
      const on = state.curveView === 'shifts' ? key === state.shiftHorizon : state.curveHorizons.has(key);
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  root.addEventListener('click', (event) => {
    const cardBtn = event.target.closest('[data-macro-card]');
    if (cardBtn) { setOpenCard(cardBtn.dataset.macroCard); return; }

    if (event.target.closest('[data-drawer-close]')) { setOpenCard(''); return; }

    const jumpBtn = event.target.closest('[data-jump-section]');
    if (jumpBtn) {
      const targetKey = jumpBtn.dataset.jumpSection;
      const tab = $(`[data-section-key="${targetKey}"]`, root);
      if (tab) tab.click();
      return;
    }

    const rangeBtn = event.target.closest('[data-zone-range]');
    if (rangeBtn) {
      const zone = rangeBtn.dataset.zoneRange;
      const years = Number(rangeBtn.dataset.years);
      if (!zone || !years || state.ranges[zone] === years) return;
      state.ranges[zone] = years;
      syncActiveGroup($$(`[data-range-group="${zone}"] button`, root), rangeBtn);
      renderZone(zone);
      return;
    }

    const inflBtn = event.target.closest('[data-inflation-mode]');
    if (inflBtn) {
      const next = inflBtn.dataset.inflationMode;
      if (!next || state.inflationMode === next) return;
      state.inflationMode = next;
      syncActiveGroup($$('[data-inflation-mode]', root), inflBtn);
      renderInflation();
      return;
    }

    const anchorBtn = event.target.closest('[data-cycle-anchor]');
    if (anchorBtn) {
      const next = anchorBtn.dataset.cycleAnchor;
      if (!next || state.cycleAnchor === next) return;
      state.cycleAnchor = next;
      syncActiveGroup($$('[data-cycle-anchor]', root), anchorBtn);
      renderCycleQuadrant();
      return;
    }

    const cycleMonthBtn = event.target.closest('[data-cycle-months]');
    if (cycleMonthBtn) {
      const next = Number(cycleMonthBtn.dataset.cycleMonths);
      if (!next || state.cycleMonths === next) return;
      state.cycleMonths = next;
      syncActiveGroup($$('[data-cycle-months]', root), cycleMonthBtn);
      renderCycleQuadrant();
      return;
    }

    const bevBtn = event.target.closest('[data-bev-months]');
    if (bevBtn) {
      const next = Number(bevBtn.dataset.bevMonths);
      if (!next || state.beveridgeMonths === next) return;
      state.beveridgeMonths = next;
      syncActiveGroup($$('[data-bev-months]', root), bevBtn);
      renderBeveridge();
      return;
    }

    const rstarBtn = event.target.closest('[data-rstar]');
    if (rstarBtn) {
      const next = rstarBtn.dataset.rstar;
      if (!next || state.rStar === next) return;
      state.rStar = next;
      syncActiveGroup($$('[data-rstar]', root), rstarBtn);
      renderTaylor();
      return;
    }

    const curveViewBtn = event.target.closest('[data-curve-view]');
    if (curveViewBtn) {
      const next = curveViewBtn.dataset.curveView;
      if (!next || state.curveView === next) return;
      state.curveView = next;
      syncActiveGroup($$('[data-curve-view]', root), curveViewBtn);
      syncCurveChips();
      renderCurveChart();
      return;
    }

    const curveHorizonBtn = event.target.closest('[data-curve-horizon]');
    if (curveHorizonBtn) {
      const key = curveHorizonBtn.dataset.curveHorizon;
      if (!key) return;
      if (state.curveView === 'shifts') {
        state.shiftHorizon = key;
      } else if (state.curveHorizons.has(key)) {
        state.curveHorizons.delete(key);
      } else {
        state.curveHorizons.add(key);
      }
      syncCurveChips();
      renderCurveChart();
      return;
    }

    const bridgeBtn = event.target.closest('[data-bridge-window]');
    if (bridgeBtn) {
      const next = Number(bridgeBtn.dataset.bridgeWindow);
      if (!next || state.bridgeWindow === next) return;
      state.bridgeWindow = next;
      syncActiveGroup($$('[data-bridge-window]', root), bridgeBtn);
      renderBridge();
      return;
    }

    const fomcBtn = event.target.closest('[data-fomc-tab]');
    if (fomcBtn) {
      const next = fomcBtn.dataset.fomcTab;
      if (!next || state.fomcTab === next) return;
      state.fomcTab = next;
      syncActiveGroup($$('[data-fomc-tab]', root), fomcBtn);
      $$('[data-fomc-pane]', root).forEach((pane) => {
        pane.hidden = pane.dataset.fomcPane !== next;
      });
      if (next === 'timeline') {
        renderFomcTone();
        charts.resizeAll();
      }
      return;
    }

    const chinaScaleBtn = event.target.closest('[data-china-scale] button');
    if (chinaScaleBtn) {
      const next = chinaScaleBtn.dataset.scale;
      if (!next || chinaScale === next) return;
      chinaScale = next;
      syncActiveGroup($$('[data-china-scale] button', root), chinaScaleBtn);
      paintChina();
      return;
    }

    const chinaRangeBtn = event.target.closest('[data-china-range] button');
    if (chinaRangeBtn) {
      const next = chinaRangeBtn.dataset.years;
      if (!next || chinaRange === next) return;
      chinaRange = next;
      syncActiveGroup($$('[data-china-range] button', root), chinaRangeBtn);
      paintChina();
      return;
    }

    if (event.target.closest('[data-transmission-retry]')) {
      chinaPayload = null;
      loadChina();
    }
  });

  if (params.series && CARD_CONFIG.some((c) => c.id === params.series)) {
    setOpenCard(params.series);
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && state.openCard) setOpenCard('');
  };
  document.addEventListener('keydown', onKeyDown);

  return () => {
    state.disposed = true;
    document.removeEventListener('keydown', onKeyDown);
  };
}
