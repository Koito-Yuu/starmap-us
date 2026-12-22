import { api } from '../api.js';
import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { $, esc, fmtDate, fmtNum, fmtSigned as signed, safeUrl } from '../utils.js';
import { asOfBadge, bindSections, briefLink, viewHead } from './common.js';

export const meta = {
  title: '宏观研究',
  eyebrow: 'MACRO RESEARCH',
};

const RANGE_YEARS = [5, 10];
const FRED_CSV = 'FRED fredgraph.csv';
const FRED_BASE = 'https://fred.stlouisfed.org/series/';

const CARD_CONFIG = [
  { id: 'CFNAIMA3', label: '全国活动指数', frequency: '月频', digits: 2 },
  { id: 'PCEPILFE', label: '核心 PCE 同比', frequency: '月频', digits: 2 },
  { id: 'UNRATE', label: '失业率', frequency: '月频', digits: 1 },
  { id: 'DFEDTARU', label: '联邦基金目标区间', frequency: '日频', digits: 2 },
  { id: 'DFII10', label: '10Y 实际利率', frequency: '日频', digits: 2 },
  { id: 'NFCI', label: 'NFCI · 金融条件', frequency: '周频', digits: 2 },
];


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
  return `<div class="macro-range" data-range-group="${esc(zone)}" role="group" aria-label="${esc(zone)} 研究区时间范围">${RANGE_YEARS
    .map((years) => `<button type="button" data-zone-range="${esc(zone)}" data-years="${years}" class="${years === active ? 'active' : ''}" aria-pressed="${years === active}">${years} 年</button>`)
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
  return `<button type="button" class="macro-card" title="${esc(config.frequency)} · ${esc(detail)}" data-macro-card="${esc(config.id)}" aria-expanded="false" aria-controls="macro-card-drawer">
    <span class="mc-chevron" aria-hidden="true"></span>
    <span class="mc-top">${esc(config.label)}</span>
    <span class="mc-value">${esc(value)}${unit ? `<small>${esc(unit)}</small>` : ''}</span>
    <span class="mc-foot"><span>${esc(deltaLabel)} <b>${esc(delta)}</b></span><span data-card-obs="${esc(config.id)}">观测 ${esc(fmtDate(current.as_of))}</span></span>
  </button>`;
}

function recessionWatch(rows) {
  const allowed = ['sahm', 'cfnai_3m', 'curve_10y3m'];
  const list = allowed.map((id) => (rows || []).find((item) => item.id === id)).filter(Boolean);
  if (!list.length) return ui.emptyState('衰退观察证据暂不可用', 'Sahm、CFNAIMA3 与 10Y−3M 利差均未返回有效观测。');
  return `<div class="macro-watch-list">${list.map((item) => `<article class="macro-watch-row" title="${esc(item.detail)} ${esc(item.threshold_note)}">
    <header><h3>${esc(item.label)}</h3><time>${esc(fmtDate(item.as_of))}</time></header>
    <div class="macro-reading">
      <strong>${fmtNum(item.value)}${item.id !== 'cfnai_3m' && isValue(item.value) ? '<small> pp</small>' : ''}</strong>
      <div class="macro-spark" data-watch="${esc(item.id)}" aria-hidden="true"></div>
    </div>
    <p>${esc(item.threshold_note?.split('；')[0] || item.detail || '当前观测暂不可用。')}</p>
  </article>`).join('')}</div>`;
}

function inlineStats(items) {
  return `<dl class="macro-inline-stats">${items.map((item) => `<div><dt>${esc(item.label)}</dt><dd>${esc(item.value)}</dd><dd class="macro-stat-date">观测 ${esc(fmtDate(item.asOf))}</dd></div>`).join('')}</dl>`;
}

function fomcDocumentLink(url, label, date = '') {
  const link = externalLink(url, `${label}${date ? ` · ${date}` : ''}`);
  return link || `<span class="fomc-link-empty">${esc(label)}暂不可用</span>`;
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
  return panel({
    title: 'FOMC 官方文件与日历',
    sub: '未来会议、最近声明与官方文件；不推算点阵图',
    className: 'fomc-panel',
    actions: externalLink(fomc.source_url || 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', '官方日历', 'btn small ghost'),
    body: `<div class="fomc-layout">
      <div class="fomc-primary">
        <div class="fomc-next"><span>下一次会议</span><strong>${esc(meetingLabel)}</strong><small>${esc(next?.date || '—')}</small><b>${esc(daysLabel)}</b></div>
        <div class="fomc-upcoming-head"><span>未来会议</span><small>SEP 为季度预测会议</small></div>
        <div class="fomc-upcoming">${upcomingRows}</div>
      </div>
      <div class="fomc-secondary">
        <div class="fomc-statement">
          <div class="fomc-statement-head"><span>最近声明</span><small>${esc(statement?.date || '—')}</small></div>
          ${statement?.excerpt ? `<p class="fomc-excerpt">${esc(statement.excerpt)}</p>` : '<p class="fomc-empty">最近声明暂不可用。</p>'}
          ${voteLine}
          <div class="fomc-documents">
            ${fomcDocumentLink(statement?.url, '声明原文', statement?.date)}
            ${fomcDocumentLink(minutesUrl, '会议纪要', minutesDate)}
            ${fomcDocumentLink(sepUrl, 'SEP / 点阵图', sepDate)}
          </div>
        </div>
      </div>
    </div>
    <details class="fomc-recent"><summary>最近会议 <span>折叠显示最近 ${recent.length} 次官方声明</span></summary><div class="fomc-recent-list">${recent.length
      ? recent.map((item) => externalLink(item.statement_url, `${item.date} · ${item.day_range || '会议声明'}${item.has_projections ? ' · 含 SEP' : ''}`)).join('')
      : '<p>暂无已发布声明。</p>'}</div></details>
    ${fomc.available === false ? '<p class="fomc-note">FOMC 官方日历暂时不可用；政策利率图表不受影响。</p>' : `<p class="fomc-note">声明在会议结束日 14:00 ET 发布；纪要通常约三周后发布；SEP 于每年 3、6、9、12 月会议后发布。${esc(fomc.note || '')}</p>`}`,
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
  if (!anchor) return null;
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
  const researchWindow = (points) => `${sampleText(points)}；研究区 5/10 年筛选`;
  const liquidityWindow = (key) => {
    const sample = liquidity.sample?.[key] || {};
    return `${fmtDate(sample.start)} — ${fmtDate(sample.end)} · ${sample.observations ?? 0} 个周度观测；研究区 5/10 年筛选`;
  };
  const rows = [
    row('全国活动', 'CFNAIMA3', '芝加哥联储', '指数', '官方三个月移动平均；前端不再平滑', researchWindow(series.growth?.cfnai_3m), 'CFNAIMA3'),
    row('实际 GDP', 'A191RL1Q225SBEA', '美国经济分析局（BEA）', '% SAAR', '官方季度环比折年率；不换算为同比', researchWindow(series.growth?.gdp_saar), 'A191RL1Q225SBEA'),
    row('新屋许可', 'PERMIT', '美国人口普查局 / HUD', '千套 SAAR', '水平值与三个月算术均值同图', researchWindow(series.growth?.permits), 'PERMIT'),
    row('失业率', 'UNRATE', '美国劳工统计局（BLS）', '%', '原始季调月频发布值', researchWindow(series.labor?.unrate), 'UNRATE'),
    row('Sahm 规则', 'SAHMREALTIME', '圣路易斯联储', '百分点', '使用官方实时指标，不由 UNRATE 近似重算', researchWindow(series.labor?.sahm), 'SAHMREALTIME'),
    row('非农就业', 'PAYEMS', '美国劳工统计局（BLS）', '千人', '月增量=PAYEMS(t)−PAYEMS(t−1)；三个月均值取月增量', researchWindow(series.labor?.payroll_change), 'PAYEMS'),
    row('初请失业金', 'ICSA', '美国劳工部就业与培训署（ETA）', '人', '四个周度观测的算术均值；图中换算为千人', researchWindow(series.labor?.claims_4wk), 'ICSA'),
    row('CPI', 'CPIAUCSL', '美国劳工统计局（BLS）', '季调指数 → %', '同比=(Xt/Xt−12−1)×100；3个月年化=(Xt/Xt−3)^4−1', researchWindow(series.inflation?.cpi_yoy), 'CPIAUCSL'),
    row('核心 CPI', 'CPILFESL', '美国劳工统计局（BLS）', '季调指数 → %', '同比=(Xt/Xt−12−1)×100；3个月年化=(Xt/Xt−3)^4−1', researchWindow(series.inflation?.core_cpi_yoy), 'CPILFESL'),
    row('核心 PCE', 'PCEPILFE', '美国经济分析局（BEA）', '季调指数 → %', '同比=(Xt/Xt−12−1)×100；3个月年化=(Xt/Xt−3)^4−1', researchWindow(series.inflation?.core_pce_yoy), 'PCEPILFE'),
    row('收益率曲线', 'DGS3MO / DGS2 / DGS5 / DGS10 / DGS30', '美国财政部 / 美联储 H.15', '%', '共同交易日截面；一年前取不晚于目标日期的共同交易日', `当前 ${fmtDate(curve.as_of)}；一年前 ${fmtDate(curve.one_year_ago_as_of)}；点级日期保留`, 'DGS10'),
    row('期限利差', 'DGS10 / DGS2 / DGS3MO', '美国财政部 / 美联储 H.15', '百分点', '仅对共同交易日计算 10Y−2Y 与 10Y−3M', researchWindow(series.curve_spreads?.t10y3m), 'DGS10'),
    row('10Y 实际收益率', 'DFII10', '美国财政部', '%', '原始日频发布值', researchWindow(series.rates?.real10), 'DFII10'),
    row('10Y 盈亏平衡', 'T10YIE', '圣路易斯联储', '%', '10Y 名义与 10Y 实际收益率之差；直接使用发布序列', researchWindow(series.rates?.breakeven), 'T10YIE'),
    row('5y5y 远期通胀', 'T5YIFR', '圣路易斯联储', '%', '五年后五年远期通胀预期；与 10Y 即期分解期限不同', researchWindow(series.rates?.forward5y5y), 'T5YIFR'),
    row('政策目标区间', 'DFEDTARU / DFEDTARL', '美联储理事会', '%', '直接展示上下限；不以中值替代区间', `概览 ${sampleText(series.policy_corridor?.target_upper)}；10 年窗口按需读取原始序列`, 'DFEDTARU'),
    row('EFFR / SOFR / IORB', 'EFFR / SOFR / IORB', '纽约联储 / 美联储理事会', '%', '官方发布值；IORB 仅列数值，不混入其他单位', `概览 ${sampleText(series.policy_corridor?.effective)}；EFFR/SOFR 10 年窗口按需读取`, 'EFFR'),
    row('金融条件', 'NFCI', '芝加哥联储', '指数', '原始周频指数；零轴为长期均值，4周变化取四个周度观测', researchWindow(series.credit?.nfci), 'NFCI'),
    row('净流动性代理', 'WALCL / WDTGAL / RRPONTSYD', '美联储 H.4.1 / 美国财政部 / 纽约联储', '十亿美元', liquidity.formula || 'WALCL/1000 − WDTGAL/1000 − RRPONTSYD；仅共同周三精确匹配', liquidityWindow('net_liquidity'), 'WALCL'),
    row('银行准备金', 'WRBWFRBL', '美联储 H.4.1', '十亿美元', 'WRBWFRBL/1000；独立核对，不是净流动性公式组成项', liquidityWindow('reserves'), 'WRBWFRBL'),
    row('FOMC 日历与文件', 'statement / minutes / SEP', 'Federal Reserve Board', '日期与官方文件', '保留下次会议、声明、纪要与 SEP 原始链接；不推算点阵图', '下一次会议及最近六次声明', '', 'Federal Reserve Board 官方网页', 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'),
  ];
  return `<details class="macro-method"><summary>方法、口径与来源审计 <span>指标 · 转换 · 样本窗口 · 原始链接</span></summary><div>
    <div class="macro-audit-scroll"><table class="macro-audit-table"><thead><tr><th>指标</th><th>序列 ID</th><th>原始机构</th><th>获取渠道</th><th>单位</th><th>转换公式 / 口径</th><th>样本窗口</th><th>源链接</th></tr></thead><tbody>${rows.map((item) => `<tr>
      <td>${esc(item.indicator)}</td><td class="macro-id">${esc(item.ids)}</td><td>${esc(item.institution)}</td><td>${esc(item.channel)}</td><td>${esc(item.unit)}</td><td>${esc(item.transform)}</td><td>${esc(item.window)}</td><td>${externalLink(item.sourceUrl, '源页面')}</td>
    </tr>`).join('')}</tbody></table></div>
    <p class="macro-method-note">${esc(data.data_note || '各序列发布频率、参考期与修订机制不同。')} 研究区不启用默认缩放或断轴；概览长序列由后端等距抽样并保留首尾。所有参考线均为历史或会计口径参照，不是确定预测。</p>
  </div></details>`;
}

export async function mount(root, params, ctx) {
  const { signal, isActive } = ctx;
  const state = {
    ranges: { growth: 5, inflation: 5, policy: 5, credit: 5 },
    inflationMode: 'yoy',
    openCard: '',
    pceRelease: null,
    policyToken: 0,
    policyHistory: null,
    policyLoading: false,
    policyError: '',
    disposed: false,
  };

  root.innerHTML = `<section class="view">${viewHead({
    eyebrow: meta.eyebrow,
    title: '美国宏观研究',
    sub: '读取增长、就业、通胀、政策与流动性原始观测及明确派生口径。',
    actions: `<span class="as-of"><span class="dot"></span>正在同步宏观观测…</span>${briefLink}`,
  })}<div class="panel">${ui.loadingInline('正在加载宏观研究数据…')}</div></section>`;

  let data;
  try {
    data = await api.get('/api/macro/overview', { signal, timeout: 45000 });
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
  const credit = data.credit || {};
  const liquidity = data.liquidity || {};
  const cycle = data.cycle || {};
  const sourceCards = new Map((Array.isArray(data.cards) ? data.cards : []).map((card) => [card.id, card]));
  const cacheState = data._cache?.refreshing ? '缓存后台刷新中' : data._cache?.stale ? '缓存待更新' : '';
  const policyRange = isValue(policy.target_lower) && isValue(policy.target_upper)
    ? `${fmtNum(policy.target_lower, 2)}%–${fmtNum(policy.target_upper, 2)}%`
    : '—';
  const policyStats = inlineStats([
    { label: '目标区间', value: policyRange, asOf: policy.series_as_of?.target },
    { label: 'EFFR', value: `${fmtNum(policy.effective, 2)}%`, asOf: policy.series_as_of?.effective },
    { label: 'SOFR', value: `${fmtNum(policy.sofr, 2)}%`, asOf: policy.series_as_of?.sofr },
    { label: 'IORB', value: `${fmtNum(policy.iorb, 2)}%`, asOf: policy.series_as_of?.iorb },
  ]);
  const inflationModeSwitch = `<div class="macro-mode" role="group" aria-label="通胀口径"><button type="button" data-inflation-mode="yoy" class="active" aria-pressed="true">同比</button><button type="button" data-inflation-mode="annualized" aria-pressed="false">3 个月年化</button></div>`;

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
    <div data-section="cycle" data-label="周期定位">
    <div class="macro-focus-grid">
      <section class="panel macro-panel macro-cycle-panel">
        <div class="panel-head"><div class="panel-title">经济周期象限 <span class="sub">CFNAI 3M × 核心 CPI 同比 · 近 36 个月</span></div></div>
        <div class="panel-body">
          ${(cycle.trail || []).length
            ? `<dl class="cycle-readings">
                <div><dt>当前环境</dt><dd>${esc(cycle.label || '—')}</dd></div>
                <div><dt>增长动能</dt><dd>${signed(cycle.current?.x, 2)}</dd></div>
                <div><dt>核心 CPI 同比</dt><dd>${isValue(cycle.current?.y) ? `${fmtNum(cycle.current.y, 2)}%` : '—'}</dd></div>
                <div><dt>观测期</dt><dd>${esc(cycle.current?.date || '—')}</dd></div>
              </dl>
              ${chartDiv('cycle', 'macro-chart--cycle')}
              <p class="macro-panel-note">增长以 ${fmtNum(cycle.thresholds?.growth ?? 0, 0)} 为趋势中性值，通胀参考线为 ${fmtNum(cycle.thresholds?.inflation ?? 2, 0)}%。轨迹描述历史环境，不预测未来周期。</p>`
            : ui.emptyState('暂无周期轨迹', 'CFNAI 3M 与核心 CPI 同比缺少共同月份。')}
        </div>
      </section>
      ${panel({ title: '衰退观察', sub: '近 2 年走势 · 三项指标独立观察，不合成概率', className: 'macro-watch-panel', body: recessionWatch(data.recession_watch) })}
    </div>

    </div>
    <div data-section="growth" data-label="增长与就业">
    ${sectionHead('按最新观测期回溯，保留各指标发布频率', 'growth', state.ranges.growth)}
    <div class="macro-grid">
      ${panel({ title: '全国活动指数', sub: 'CFNAIMA3 · 3 个月移动平均', body: chartDiv('cfnai') })}
      ${panel({ title: '实际 GDP', sub: '季度环比折年率 · A191RL1Q225SBEA', body: chartDiv('gdp') })}
      ${panel({ title: '新屋许可', sub: 'PERMIT 水平与三个月均值 · 千套 SAAR', body: chartDiv('permits') })}
      ${panel({ title: '失业率与 Sahm 规则', sub: '失业率（%）与官方 Sahm 指标（百分点）', body: chartDiv('labor-levels', 'macro-chart--multiples') })}
      ${panel({ title: '非农就业流量', sub: '月度增量柱与三个月均值线 · 千人', body: chartDiv('payroll') })}
      ${panel({ title: '初请失业金', sub: 'ICSA 四周均值 · 独立周频视图 · 千人', body: chartDiv('claims') })}
    </div>
    </div>
    <div data-section="inflation" data-label="通胀与利率">
    ${sectionHead('收益率曲线固定对比当前与一年前', 'inflation', state.ranges.inflation)}
    <div class="macro-grid">
      ${panel({ title: '收益率曲线', sub: `当前 ${fmtDate(curve.as_of)} · 一年前 ${fmtDate(curve.one_year_ago_as_of)} · 缺失期限不补线`, body: chartDiv('curve') })}
      ${panel({ title: '通胀趋势', sub: 'CPI / 核心 CPI / 核心 PCE', actions: inflationModeSwitch, body: chartDiv('inflation') })}
      ${panel({ title: '期限利差', sub: '10Y−3M 与 10Y−2Y · 共同交易日差值', body: chartDiv('spreads') })}
      ${panel({ title: '10Y 利率分解', sub: '名义 / 实际 / 盈亏平衡；5y5y 虚线为不同期限的远期预期', body: chartDiv('real-rates') })}
    </div>

    </div>
    <div data-section="policy" data-label="政策与流动性">
    ${sectionHead('适用于政策走廊与流动性指标', 'policy', state.ranges.policy)}
    <div class="macro-grid">
      ${panel({ title: '政策走廊', sub: '目标上下限 / EFFR / SOFR · IORB 单列数值', body: `${policyStats}${chartDiv('corridor')}` })}
      ${panel({ title: '净流动性与银行准备金', sub: '十亿美元 · 独立纵轴', body: `${liquiditySummary(liquidity)}${chartDiv('liquidity', 'macro-chart--multiples')}<p class="macro-panel-note">净流动性是自定义周频代理、非官方指标，也不是银行准备金本身；准备金仅作独立核对。仅使用共同周三的精确 RRP 观测，不前向填充。</p>` })}
    </div>
    ${fomcSection(data)}

    </div>
    <div data-section="china" data-label="对 A 股传导">
    <div class="research-toolbar">
      <p><strong>观察区间</strong><span>按美联储目标利率变动方向划分阶段</span></p>
      <div class="macro-range" data-china-range role="group" aria-label="利率周期传导时间范围">
        <button type="button" data-years="all" class="active" aria-pressed="true">全部</button>
        <button type="button" data-years="10y" aria-pressed="false">近 10 年</button>
        <button type="button" data-years="5y" aria-pressed="false">近 5 年</button>
      </div>
    </div>
    <section class="panel macro-panel macro-transmission">
      <div class="panel-head"><div class="panel-title">美联储利率周期 × A 股 <span class="sub">上证指数 / 创业板指 / 科创50 · 左轴对数点位，右轴政策利率中点</span></div><div class="panel-actions" data-transmission-asof></div></div>
      <div class="panel-body" data-transmission-body>
        <div class="signal-loading">正在加载 A 股指数与政策利率…</div>
      </div>
    </section>

    </div>
    <div data-section="credit" data-label="金融条件">
    ${sectionHead('NFCI 原始发布值', 'credit', state.ranges.credit)}
    <div class="macro-grid">
      ${panel({ title: 'NFCI 金融条件指数', sub: `零轴为长期均值 · 4 周变化 ${signed(credit.nfci_change_4w, 2)}`, body: chartDiv('nfci') })}
      ${panel({ title: '市场信用研究', sub: '比较不同评级的期权调整利差', className: 'macro-research-panel', body: '<p>结合投资级债、高收益债和 CCC 与 BB 利差，核对信用收紧是否集中于较低评级。</p><a class="btn small ghost" href="#/liquidity">查看信用分层</a>' })}
    </div>
    </div></div>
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

  function renderGrowth() {
    const growth = series.growth || {};
    const labor = series.labor || {};
    const select = windowSelector([
      growth.cfnai_3m, growth.gdp_saar, growth.permits, growth.permits_3m_avg,
      labor.unrate, labor.sahm, labor.payroll_change, labor.payroll_3m_avg, labor.claims_4wk,
    ], state.ranges.growth);
    const cfnai = select(growth.cfnai_3m);
    paintChart('cfnai', hasPoints(cfnai), '暂无 CFNAIMA3 数据', '芝加哥联储三个月移动平均在当前窗口没有有效观测。', (el) => charts.macroLine(el, cfnai, {
      name: 'CFNAIMA3', unit: '', references: [{ value: 0, label: '0 · 趋势中性' }, { value: -0.7, label: '−0.70 · 历史观察' }],
    }));
    const gdp = select(growth.gdp_saar);
    paintChart('gdp', hasPoints(gdp), '暂无季度 GDP 数据', 'A191RL1Q225SBEA 在当前窗口没有有效季度观测。', (el) => charts.macroBar(el, gdp, {
      name: '实际 GDP 环比折年率', unit: '%', digits: 2,
    }));
    const permits = select(growth.permits);
    const permitsAverage = select(growth.permits_3m_avg);
    paintChart('permits', hasPoints(permits) || hasPoints(permitsAverage), '暂无新屋许可数据', 'PERMIT 水平与三个月均值在当前窗口均不可用。', (el) => charts.macroBarLine(el,
      { name: 'PERMIT 水平', points: permits },
      [{ name: '三个月均值', points: permitsAverage }],
      { unit: ' 千套', digits: 0, valueFormatter: (value) => fmtNum(value, 0) },
    ));
    const unrate = select(labor.unrate);
    const sahm = select(labor.sahm);
    paintChart('labor-levels', hasPoints(unrate) || hasPoints(sahm), '暂无失业率与 Sahm 数据', 'UNRATE 与 SAHMREALTIME 在当前窗口均不可用。', (el) => charts.macroSmallMultiples(el, [
      { name: '失业率（%）', points: unrate, unit: '%', digits: 1 },
      { name: 'SAHMREALTIME · 官方 Sahm（百分点）', points: sahm, unit: ' pp', digits: 2, references: [{ value: 0.5, label: '0.50 pp · 官方规则参考' }] },
    ]));
    const payroll = select(labor.payroll_change);
    const payrollAverage = select(labor.payroll_3m_avg);
    paintChart('payroll', hasPoints(payroll) || hasPoints(payrollAverage), '暂无非农就业流量', '非农月增量与三个月均值在当前窗口均不可用。', (el) => charts.macroBarLine(el,
      { name: '非农月增量', points: payroll },
      [{ name: '三个月均值', points: payrollAverage }],
      { unit: ' 千人', digits: 0, valueFormatter: (value) => fmtNum(value, 0) },
    ));
    const claims = select(labor.claims_4wk).map((point) => ({ d: point.d, v: isValue(point.v) ? Number(point.v) / 1000 : null }));
    paintChart('claims', hasPoints(claims), '暂无初请周频数据', 'ICSA 四周均值在当前窗口没有有效周度观测。', (el) => charts.macroLine(el, claims, {
      name: '初请四周均值', unit: ' 千人', digits: 0, area: false, valueFormatter: (value) => fmtNum(value, 0),
    }));
  }

  let chinaPayload = null;
  let chinaRange = 'all';
  let chinaToken = 0;

  function transmissionStats(payload) {
    const stats = payload?.stats || {};
    const indexes = payload?.indexes || [];
    const columns = [
      ['加息月均', stats.hike_monthly],
      ['降息月均', stats.cut_monthly],
      ['决议后 20 日', stats.post_decision_20d],
    ];
    return `<div class="transmission-scroll">
      <table class="transmission-stats" aria-label="政策利率变动与 A 股平均涨跌幅">
        <thead><tr><th scope="col">指数</th>${columns.map(([label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead>
        <tbody>${indexes.map((item) => `<tr><th scope="row">${esc(item.label)}</th>
          ${columns.map(([, values]) => `<td>${signed(values?.[item.id], 1, '%')}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table></div>
      <p class="transmission-sample">决议后 20 日为 ${fmtNum(stats.post_decision_samples?.sh, 0)} 次政策利率变动后的平均涨跌幅，极端行情可能影响均值。</p>`;
  }

  function transmissionBody(payload) {
    return `${transmissionStats(payload)}
      <div class="chart macro-chart--transmission" data-transmission-chart></div>
      <div class="chart-subhead">同一轮利率周期内的区间累计涨跌幅 <span>按各指数自身交易日计算</span></div>
      <div class="chart macro-chart--transmission-bars" data-transmission-bars></div>
      <p class="macro-panel-note">${esc(payload.note || '')}</p>`;
  }

  function paintChina() {
    if (!chinaPayload) return;
    charts.chinaTransmission($('[data-transmission-chart]', root), chinaPayload, { range: chinaRange });
    charts.chinaCycleBars($('[data-transmission-bars]', root), chinaPayload);
  }

  async function loadChina() {
    const body = $('[data-transmission-body]', root);
    if (!body) return;
    const token = ++chinaToken;
    try {
      const payload = await api.get('/api/macro/china-transmission', { signal, timeout: 90000 });
      if (token !== chinaToken || !isActive()) return;
      if (!payload?.available) {
        body.innerHTML = ui.emptyState('暂无传导数据', payload?.note || 'A 股指数与政策利率暂不可用。');
        return;
      }
      chinaPayload = payload;
      const asOf = $('[data-transmission-asof]', root);
      if (asOf) asOf.innerHTML = asOfBadge(payload.as_of, '数据截至');
      body.innerHTML = transmissionBody(payload);
      paintChina();
    } catch (error) {
      if (token !== chinaToken || !isActive() || error?.name === 'AbortError') return;
      body.innerHTML = `${ui.emptyState('传导数据加载失败', 'A 股指数或政策利率暂不可用，可稍后重试。')}<div class="macro-retry"><button type="button" class="btn small ghost" data-transmission-retry>重试</button></div>`;
    }
  }

  Array.from(root.querySelectorAll('[data-china-range] button')).forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.years;
      if (!next || next === chinaRange) return;
      chinaRange = next;
      Array.from(root.querySelectorAll('[data-china-range] button')).forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      paintChina();
    });
  });

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-transmission-retry]')) loadChina();
  });

  function renderCycle() {
    const histories = {
      sahm: series.labor?.sahm,
      cfnai_3m: series.growth?.cfnai_3m,
      curve_10y3m: series.curve_spreads?.t10y3m,
    };
    for (const [key, points] of Object.entries(histories)) {
      const el = $(`[data-watch="${key}"]`, root);
      if (!el || !hasPoints(points)) continue;
      const select = windowSelector([points], 2);
      charts.sparkline(el, select(points).map((point) => point.v), null);
    }
    const item = data.cycle || {};
    paintChart('cycle', (item.trail || []).length > 0, '暂无周期轨迹', 'CFNAI 3M 与核心 CPI 同比缺少共同月份。', (el) => charts.macroQuadrant(el, { trail: item.trail, current: item.current, thresholds: item.thresholds || {} }));
  }

  function renderCurve() {
    paintChart('curve', hasCurvePoints(curve.current) || hasCurvePoints(curve.one_year_ago), '暂无收益率曲线截面', '当前与一年前共同交易日曲线均不可用；缺失期限不会插值。', (el) => charts.yieldCurve(el, curve.current || [], curve.one_year_ago || []));
  }

  function inflationSelector() {
    const inflation = series.inflation || {};
    const rates = series.rates || {};
    const spreads = series.curve_spreads || {};
    return windowSelector([
      ...Object.values(inflation), ...Object.values(rates), ...Object.values(spreads),
    ], state.ranges.inflation);
  }

  function renderInflationHistory() {
    const select = inflationSelector();
    const suffix = state.inflationMode === 'yoy' ? 'yoy' : '3m_annualized';
    const modeLabel = state.inflationMode === 'yoy' ? '同比' : '3 个月年化';
    const groups = [
      { name: `CPI ${modeLabel}`, points: select(series.inflation?.[`cpi_${suffix}`]) },
      { name: `核心 CPI ${modeLabel}`, points: select(series.inflation?.[`core_cpi_${suffix}`]) },
      { name: `核心 PCE ${modeLabel}`, points: select(series.inflation?.[`core_pce_${suffix}`]) },
    ];
    paintChart('inflation', groups.some((group) => hasPoints(group.points)), `暂无通胀${modeLabel}数据`, `CPI、核心 CPI 与核心 PCE 的${modeLabel}序列在当前窗口均不可用。`, (el) => charts.macroMultiLine(el, groups, { unit: '%', digits: 2 }));
  }

  function renderRatePanels() {
    const select = inflationSelector();
    const spreads = series.curve_spreads || {};
    const spreadGroups = [
      { name: '10Y−3M', points: select(spreads.t10y3m) },
      { name: '10Y−2Y', points: select(spreads.t10y2y) },
    ];
    paintChart('spreads', spreadGroups.some((group) => hasPoints(group.points)), '暂无期限利差数据', '10Y−3M 与 10Y−2Y 的共同交易日序列在当前窗口均不可用。', (el) => charts.macroMultiLine(el, spreadGroups, {
      unit: ' pp', digits: 2, references: [{ value: 0, label: '0 · 利差零轴' }],
    }));
    const rates = series.rates || {};
    const rateGroups = [
      { name: '10Y 名义收益率', shortName: '名义', points: select(rates.nominal10) },
      { name: '10Y 实际收益率', shortName: '实际', points: select(rates.real10) },
      { name: '10Y 盈亏平衡', shortName: '盈亏平衡', points: select(rates.breakeven) },
      { name: '5y5y 远期通胀', shortName: '5y5y 远期', points: select(rates.forward5y5y), dashed: true },
    ];
    paintChart('real-rates', rateGroups.some((group) => hasPoints(group.points)), '暂无利率分解数据', '10Y 名义、实际、盈亏平衡与 5y5y 序列在当前窗口均不可用。', (el) => charts.macroMultiLine(el, rateGroups, { unit: '%', digits: 2 }));
  }

  function policyCorridorSource() {
    return state.ranges.policy === 10 && state.policyHistory ? state.policyHistory : series.policy_corridor || {};
  }

  function policySelector() {
    const corridor = policyCorridorSource();
    const liquiditySeries = series.liquidity || {};
    return windowSelector([
      corridor.target_upper, corridor.target_lower, corridor.effective, corridor.sofr,
      liquiditySeries.net_liquidity, liquiditySeries.reserves,
    ], state.ranges.policy);
  }

  function renderCorridor() {
    const el = $('[data-chart="corridor"]', root);
    if (!el) return;
    if (state.ranges.policy === 10 && !state.policyHistory) {
      charts.clear(el);
      if (state.policyLoading) {
        el.innerHTML = ui.loadingInline('正在按需读取 10 年政策走廊原始序列…');
      } else {
        el.innerHTML = ui.emptyState('10 年政策走廊暂不可用', state.policyError || '请选择重试以读取目标上下限、EFFR 与 SOFR 原始序列。', '<button class="btn small" type="button" data-policy-retry>重试读取</button>');
      }
      return;
    }
    const select = policySelector();
    const corridor = policyCorridorSource();
    const groups = [
      { name: '目标上限', points: select(corridor.target_upper), step: true },
      { name: '目标下限', points: select(corridor.target_lower), step: true, dashed: true },
      { name: 'EFFR', points: select(corridor.effective) },
      { name: 'SOFR', points: select(corridor.sofr), dashed: true },
    ];
    paintChart('corridor', groups.some((group) => hasPoints(group.points)), '暂无政策走廊数据', '目标上下限、EFFR 与 SOFR 在当前窗口均不可用；IORB 数值仍保留在上方。', (chartEl) => charts.macroMultiLine(chartEl, groups, { unit: '%', digits: 2 }));
  }

  function renderLiquidity() {
    const select = policySelector();
    const liquiditySeries = series.liquidity || {};
    const net = select(liquiditySeries.net_liquidity);
    const reserves = select(liquiditySeries.reserves);
    paintChart('liquidity', hasPoints(net) || hasPoints(reserves), '暂无净流动性与准备金样本', '共同周三代理与独立准备金核对在当前窗口均不可用。', (el) => charts.macroSmallMultiples(el, [
      { name: '净流动性代理（非官方）', points: net, unit: ' B', digits: 1, valueFormatter: (value) => fmtNum(value, 0) },
      { name: '银行准备金（独立核对）', points: reserves, unit: ' B', digits: 1, valueFormatter: (value) => fmtNum(value, 0) },
    ]));
  }

  function renderCredit() {
    const select = windowSelector([series.credit?.nfci], state.ranges.credit);
    const nfci = select(series.credit?.nfci);
    paintChart('nfci', hasPoints(nfci), '暂无 NFCI 数据', '芝加哥联储金融条件指数在当前窗口没有有效周度观测。', (el) => charts.macroLine(el, nfci, {
      name: 'NFCI', unit: '', references: [{ value: 0, label: '0 · 长期均值' }],
    }));
  }

  async function ensurePolicyHistory() {
    if (state.policyHistory || state.policyLoading || state.disposed) return;
    state.policyLoading = true;
    state.policyError = '';
    const token = ++state.policyToken;
    renderCorridor();
    try {
      const ids = ['DFEDTARU', 'DFEDTARL', 'EFFR', 'SOFR'];
      const payloads = await Promise.all(ids.map((id) => api.get(`/api/macro/series/${id}?years=10`, { signal, timeout: 60000 })));
      if (token !== state.policyToken || state.disposed || !isActive()) return;
      state.policyHistory = {
        target_upper: payloads[0]?.points || [],
        target_lower: payloads[1]?.points || [],
        effective: payloads[2]?.points || [],
        sofr: payloads[3]?.points || [],
      };
      state.policyLoading = false;
      if (state.ranges.policy === 10) renderCorridor();
    } catch (error) {
      if (error?.name === 'AbortError' || token !== state.policyToken || state.disposed) return;
      state.policyLoading = false;
      state.policyError = error.message || '上游序列读取失败。';
      if (state.ranges.policy === 10) renderCorridor();
    }
  }

  function renderZone(zone) {
    if (zone === 'growth') renderGrowth();
    else if (zone === 'inflation') {
      renderInflationHistory();
      renderRatePanels();
    } else if (zone === 'policy') {
      renderCorridor();
      renderLiquidity();
    } else if (zone === 'credit') renderCredit();
  }

  const visited = new Set();
  bindSections(root, params.section, (key) => {
    if (visited.has(key)) return charts.resizeAll();
    visited.add(key);
    if (key === 'cycle') renderCycle();
    else if (key === 'china') loadChina();
    else {
      if (key === 'inflation') renderCurve();
      renderZone(key);
    }
  });

  const cardGrid = $('.macro-cards', root);
  const cardDrawer = $('[data-card-drawer]', root);

  const latestOf = (points) => {
    const list = (points || []).filter((point) => isValue(point?.v));
    return list.length ? list[list.length - 1] : null;
  };
  const changeOver = (points, steps) => {
    const list = (points || []).filter((point) => isValue(point?.v));
    if (list.length <= steps) return null;
    return Number(list[list.length - 1].v) - Number(list[list.length - 1 - steps].v);
  };
  const detailStat = (label, value, sub = '') => ({ label, value, sub });
  const pct = (value, digits = 2) => (isValue(value) ? `${fmtNum(value, digits)}%` : '—');
  const pp = (value, digits = 2) => (isValue(value) ? `${signed(value, digits)} pp` : '—');

  function cardDetail(id) {
    const infl = data.inflation || {};
    const policy = data.policy || {};
    const growth = series.growth || {};
    const labor = series.labor || {};
    const rates = series.rates || {};
    const corridor = series.policy_corridor || {};
    const creditSeries = series.credit || {};

    if (id === 'CFNAIMA3') {
      const points = growth.cfnai_3m || [];
      const latest = latestOf(points);
      return {
        title: 'CFNAI 三个月移动平均',
        sub: '月频 · 芝加哥联储全国活动指数 · 0 与 −0.70 为历史观察参考',
        unit: '',
        groups: [{ name: 'CFNAIMA3', points }],
        references: [{ value: 0, label: '0 · 趋势中性' }, { value: -0.7, label: '−0.70 · 历史观察' }],
        stats: [
          detailStat('最新', latest ? fmtNum(latest.v, 2) : '—', latest ? `观测 ${fmtDate(latest.d)}` : ''),
          detailStat('3 个月变化', pp(changeOver(points, 3)), '相对三个月前'),
          detailStat('12 个月变化', pp(changeOver(points, 12)), '相对一年前'),
        ],
        note: '官方三个月移动平均；负值表示活动低于长期趋势，−0.70 为常用的衰退观察参考线。',
      };
    }

    if (id === 'PCEPILFE') {
      const release = state.pceRelease;
      const stats = [
        detailStat('核心 PCE 同比', pct(infl.core_pce_yoy), `观测 ${fmtDate(infl.as_of?.core_pce_yoy)}`),
        detailStat('整体 PCE 同比', pct(infl.pce_yoy), `观测 ${fmtDate(infl.as_of?.pce_yoy)}`),
        detailStat('核心 PCE 3M 年化', pct(infl.core_pce_3m_annualized), '最近三个月年化'),
        detailStat('核心 PCE 环比', pct(infl.core_pce_mom), `观测 ${fmtDate(infl.as_of?.core_pce_mom)}`),
      ];
      if (release?.published) {
        stats.push(detailStat('本期发布', fmtDate(release.published), 'BEA · Personal Income and Outlays'));
      }
      if (release?.next_release) {
        stats.push(detailStat('下期发布', fmtDate(release.next_release), 'BEA 官方日程'));
      }
      return {
        title: '核心 PCE 与整体 PCE',
        sub: '季调月频 · 同比、环比与 3 个月年化并列展示',
        unit: '%',
        groups: [
          { name: '核心 PCE 同比', points: series.inflation?.core_pce_yoy || [] },
          { name: '整体 PCE 同比', points: series.inflation?.pce_yoy || [] },
          { name: '核心 PCE 3M 年化', points: series.inflation?.core_pce_3m_annualized || [], dashed: true },
        ],
        stats,
        note: release?.available === false
          ? '同比=(Xt/Xt−12−1)×100；3 个月年化=(Xt/Xt−3)^4−1。BEA 发布日暂时不可用。'
          : '同比=(Xt/Xt−12−1)×100；3 个月年化=(Xt/Xt−3)^4−1；环比由最近两期指数计算。发布日来自 BEA 官方新闻稿与日程。',
      };
    }

    if (id === 'UNRATE') {
      const points = labor.unrate || [];
      const sahm = latestOf(labor.sahm);
      const latest = latestOf(points);
      return {
        title: '失业率与 Sahm 规则',
        sub: '月频 · BLS 季调失业率 · Sahm 为官方实时指标',
        unit: '%',
        groups: [{ name: 'UNRATE', points }],
        stats: [
          detailStat('最新失业率', pct(latest?.v, 1), latest ? `观测 ${fmtDate(latest.d)}` : ''),
          detailStat('官方 Sahm', sahm ? `${fmtNum(sahm.v, 2)} pp` : '—', sahm ? `观测 ${fmtDate(sahm.d)}` : ''),
          detailStat('3 个月变化', pp(changeOver(points, 3)), '相对三个月前'),
          detailStat('12 个月变化', pp(changeOver(points, 12)), '相对一年前'),
        ],
        note: 'Sahm 规则使用官方 SAHMREALTIME，不由失业率近似重算；0.50 pp 为官方规则参考。',
      };
    }

    if (id === 'DFEDTARU') {
      const upper = corridor.target_upper || [];
      const lower = corridor.target_lower || [];
      const effective = corridor.effective || [];
      return {
        title: '联邦基金目标区间',
        sub: '日频 · 上限 / 下限 / EFFR · 中值仅用于展示区间位置',
        unit: '%',
        groups: [
          { name: '目标上限', points: upper },
          { name: '目标下限', points: lower },
          { name: 'EFFR', points: effective, dashed: true },
        ],
        stats: [
          detailStat('目标区间', isValue(policy.target_lower) && isValue(policy.target_upper)
            ? `${fmtNum(policy.target_lower, 2)}%–${fmtNum(policy.target_upper, 2)}%`
            : '—'),
          detailStat('目标中值', pct(policy.target_mid), '上下限中点'),
          detailStat('6 个月变化', pp(policy.target_change_6m), '中值口径'),
          detailStat('12 个月变化', pp(policy.target_change_12m), '中值口径'),
        ],
        note: '目标区间来自 DFEDTARU/DFEDTARL；EFFR、SOFR、IORB 均为官方发布值。',
      };
    }

    if (id === 'DFII10') {
      const real = rates.real10 || [];
      const nominal = rates.nominal10 || [];
      const latest = latestOf(real);
      return {
        title: '10 年期实际收益率',
        sub: '日频 · 名义利率与通胀预期分解',
        unit: '%',
        groups: [
          { name: '10Y 实际收益率', points: real },
          { name: '10Y 名义收益率', points: nominal, dashed: true },
        ],
        stats: [
          detailStat('实际收益率', pct(latest?.v, 3), latest ? `观测 ${fmtDate(latest.d)}` : ''),
          detailStat('10Y 盈亏平衡', pct(rates.breakeven10), '名义 − 实际'),
          detailStat('5y5y 远期通胀', pct(rates.forward_5y5y), '五年后五年远期'),
          detailStat('1 个月变化', pp(rates.change_1m?.real10, 3), '实际收益率'),
        ],
        note: '实际收益率直接使用 DFII10；盈亏平衡为 T10YIE 发布序列，不另行插值。',
      };
    }

    const nfci = creditSeries.nfci || [];
    const latestNfci = latestOf(nfci);
    return {
      title: 'NFCI 金融条件指数',
      sub: '周频 · 芝加哥联储 · 0 为长期均值，正值偏紧',
      unit: '',
      groups: [{ name: 'NFCI', points: nfci }],
      references: [{ value: 0, label: '0 · 长期均值' }],
      stats: [
        detailStat('最新', latestNfci ? fmtNum(latestNfci.v, 2) : '—', latestNfci ? `观测 ${fmtDate(latestNfci.d)}` : ''),
        detailStat('4 周变化', isValue(data.credit?.nfci_change_4w) ? signed(data.credit.nfci_change_4w, 2) : '—', '四个周度观测'),
        detailStat('12 个月变化', isValue(changeOver(nfci, 52)) ? signed(changeOver(nfci, 52), 2) : '—', '相对一年前'),
      ],
      note: 'NFCI 为原始周频指数；零轴为长期均值，不代表官方阈值。',
    };
  }

  function paintCardDetail(id) {
    const spec = cardDetail(id);
    if (!spec) return;
    const groups = (spec.groups || []).filter((group) => hasPoints(group.points));
    charts.clear($('[data-detail-chart]', cardDrawer));
    cardDrawer.innerHTML = `
      <div class="macro-card-drawer-head">
        <div><h3>${esc(spec.title)}</h3><p>${esc(spec.sub)}</p></div>
        <button class="btn small ghost" type="button" data-drawer-close>收起</button>
      </div>
      <div class="macro-detail-grid">
        <div class="macro-detail-stats">${(spec.stats || []).map((item) => `<div><span>${esc(item.label)}</span><b>${esc(item.value)}</b>${item.sub ? `<em>${esc(item.sub)}</em>` : ''}</div>`).join('')}</div>
        <div class="chart macro-detail-chart" data-detail-chart></div>
      </div>
      <p class="macro-detail-note">${esc(spec.note || '')}</p>`;
    const chartEl = $('[data-detail-chart]', cardDrawer);
    if (!groups.length) {
      chartEl.innerHTML = ui.emptyState('暂无序列', '该指标在当前概览窗口没有可用观测。');
      return;
    }
    if (groups.length === 1) {
      charts.macroLine(chartEl, groups[0].points, {
        name: groups[0].name,
        unit: spec.unit,
        references: spec.references || [],
      });
    } else {
      charts.macroMultiLine(chartEl, groups, { unit: spec.unit });
    }
  }

  function setOpenCard(id) {
    state.openCard = id;
    const [path, query] = location.hash.split('?');
    const search = new URLSearchParams(query);
    if (id) search.set('series', id);
    else search.delete('series');
    history.replaceState(null, '', path + (search.size ? '?' + search : ''));
    cardGrid.querySelectorAll('[data-macro-card]').forEach((card) => {
      const active = card.dataset.macroCard === id;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-expanded', String(active));
    });
    if (!id) {
      charts.clear($('[data-detail-chart]', cardDrawer));
      cardDrawer.hidden = true;
      cardDrawer.innerHTML = '';
      return;
    }
    cardDrawer.hidden = false;
    paintCardDetail(id);
  }

  if (CARD_CONFIG.some((config) => config.id === params.series)) setOpenCard(params.series);

  api.get('/api/macro/pce-release', { signal, timeout: 8000 })
    .then((info) => {
      if (!isActive() || state.disposed || !info?.available) return;
      state.pceRelease = info;
      const obs = root.querySelector('[data-card-obs="PCEPILFE"]');
      if (obs && info.published) obs.textContent = `发布 ${fmtDate(info.published)}`;
      if (state.openCard === 'PCEPILFE') paintCardDetail('PCEPILFE');
    })
    .catch(() => {});

  root.addEventListener('click', (event) => {
    const card = event.target.closest('[data-macro-card]');
    if (card) {
      const id = card.dataset.macroCard;
      setOpenCard(state.openCard === id ? '' : id);
      return;
    }
    if (event.target.closest('[data-drawer-close]')) {
      setOpenCard('');
      return;
    }
    const rangeButton = event.target.closest('[data-zone-range]');
    if (rangeButton) {
      const zone = rangeButton.dataset.zoneRange;
      const years = Number(rangeButton.dataset.years);
      if (!RANGE_YEARS.includes(years) || !Object.hasOwn(state.ranges, zone)) return;
      state.ranges[zone] = years;
      root.querySelectorAll(`[data-range-group="${zone}"] [data-zone-range]`).forEach((button) => {
        const active = Number(button.dataset.years) === years;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      if (zone === 'policy' && years !== 10 && state.policyLoading) {
        state.policyToken += 1;
        state.policyLoading = false;
      }
      renderZone(zone);
      if (zone === 'policy' && years === 10) ensurePolicyHistory();
      return;
    }
    const modeButton = event.target.closest('[data-inflation-mode]');
    if (modeButton) {
      state.inflationMode = modeButton.dataset.inflationMode === 'annualized' ? 'annualized' : 'yoy';
      root.querySelectorAll('[data-inflation-mode]').forEach((button) => {
        const active = button.dataset.inflationMode === state.inflationMode;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      renderInflationHistory();
      return;
    }
    if (event.target.closest('[data-policy-retry]')) ensurePolicyHistory();
  });

  return () => {
    state.disposed = true;
    state.policyToken += 1;
  };
}
