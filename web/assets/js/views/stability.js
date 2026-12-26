import { api } from '../api.js';
import * as ui from '../ui.js';
import * as charts from '../charts.js';
import { $, $$, esc, fmtDate, fmtNum, fmtSigned, isNum } from '../utils.js';
import { asOfBadge, briefLink, viewHead } from './common.js';

export const meta = {
  title: '金融稳定',
  eyebrow: 'FINANCIAL STABILITY · FED FSR',
};

const PILLAR_NAMES = {
  all: '全部四类脆弱性',
  valuations: '资产估值脆弱性',
  borrowing: '企业与家庭借贷',
  leverage: '金融杠杆与压力',
  funding: '融资与流动性风险',
};

function heatClass(pct) {
  if (!isNum(pct)) return 'is-na';
  const v = Number(pct);
  if (v >= 85) return 'is-p85';
  if (v >= 70) return 'is-p70';
  if (v >= 50) return 'is-p50';
  if (v >= 30) return 'is-p30';
  return 'is-p0';
}

function fmtVal(v, digits = 2, unit = '') {
  if (!isNum(v)) return '—';
  const s = fmtNum(v, digits);
  return unit ? `${s}${unit === '%' || unit === 'T$' || unit === 'B$' ? unit : ' ' + unit}` : s;
}

export async function mount(root, params, ctx) {
  const { signal, isActive } = ctx;
  let data;
  try {
    data = await api.get('/api/stability/overview', { signal, timeout: 60000 });
  } catch (error) {
    if (error?.name === 'AbortError') return undefined;
    root.innerHTML = `<section class="view research-page">
      ${viewHead({ eyebrow: meta.eyebrow, title: '美国金融稳定监测', sub: '美联储 FSR 四类结构性脆弱性与 Growth-at-Risk 左尾分布。', actions: briefLink })}
      <div class="panel">${ui.errorPanel(error.message || '金融稳定数据加载失败')}</div>
    </section>`;
    ui.bindRetry(root, () => ctx.reload());
    return undefined;
  }
  if (!isActive()) return undefined;

  const pillars = data.pillars || [];
  const quarters = data.quarters || [];
  const heatmap = data.heatmap || [];
  const ofr = data.ofr_fsi || {};
  const ebp = data.fed_ebp || {};
  const gar = data.growth_at_risk || {};
  const byId = new Map(heatmap.map((row) => [row.id, row]));

  let activePillar = 'all';
  let activeIndicatorId = null;

  const pillarCardsHtml = `<div class="stab-pillars" role="group" aria-label="美联储 FSR 四类脆弱性">${pillars.map((p) => `
    <button type="button" class="stab-pillar tone-${esc(p.tone)}" data-pillar-filter="${esc(p.id)}" aria-pressed="false">
      <header><span>${esc(p.title)}</span><em class="watch-badge tone-${esc(p.tone)}">${esc(p.elevated_count)}/${esc(p.total_count)} 高位</em></header>
      <strong>${esc(p.watch_item)}</strong>
      <p class="stab-pillar-status">${esc(p.status)}</p>
      <p class="stab-pillar-desc">${esc(p.desc)}</p>
    </button>`).join('')}</div>`;

  const ofrStatsHtml = ofr.available
    ? `<dl class="macro-inline-stats">
        <div><dt>OFR FSI 总指数</dt><dd>${fmtSigned(ofr.latest?.fsi, 2)}</dd><dd class="macro-stat-date is-date">1周 ${fmtSigned(ofr.latest?.delta_1w, 2)} · ${esc(fmtDate(ofr.as_of))}</dd></div>
        <div><dt>历史分位</dt><dd>${isNum(ofr.latest?.percentile_all) ? `P${fmtNum(ofr.latest.percentile_all, 0)}` : '—'}</dd><dd class="macro-stat-date">2000 年以来全样本</dd></div>
        <div><dt>美国 / 其他发达 / 新兴</dt><dd>${fmtSigned(ofr.latest?.regions?.us, 2)} / ${fmtSigned(ofr.latest?.regions?.adv, 2)} / ${fmtSigned(ofr.latest?.regions?.em, 2)}</dd><dd class="macro-stat-date">区域压力贡献</dd></div>
        <div><dt>Fed EBP / 12M 衰退模型</dt><dd>${isNum(ebp.latest?.ebp) ? `${fmtSigned(ebp.latest.ebp, 2)} pp` : '—'} · ${isNum(ebp.latest?.rec_prob_12m) ? `${fmtNum(ebp.latest.rec_prob_12m, 1)}%` : '—'}</dd><dd class="macro-stat-date is-date">${esc(fmtDate(ebp.as_of))}</dd></div>
      </dl>`
    : '';

  const garCur = gar.current || {};
  const garStress = gar.stress_plus_1sd_nfci || {};
  const garStatsHtml = gar.available
    ? `<dl class="macro-inline-stats">
        <div><dt>5% 左尾增速 (GaR)</dt><dd class="${garCur.q05 < 0 ? 'neg' : ''}">${fmtSigned(garCur.q05, 2, '%')}</dd><dd class="macro-stat-date">当前 NFCI ${fmtSigned(gar.current_nfci, 2)}</dd></div>
        <div><dt>50% 中位数 / 95% 右尾</dt><dd>${fmtSigned(garCur.q50, 2, '%')} / ${fmtSigned(garCur.q95, 2, '%')}</dd><dd class="macro-stat-date">未来 4 季度条件分布</dd></div>
        <div><dt>NFCI +1σ 压力左尾</dt><dd class="${garStress.q05 < 0 ? 'neg' : ''}">${fmtSigned(garStress.q05, 2, '%')}</dd><dd class="macro-stat-date">左尾移动 ${fmtSigned(garStress.q05_shift, 2, ' pp')}</dd></div>
        <div><dt>压力下中位数变动</dt><dd>${fmtSigned(garStress.q50_shift, 2, ' pp')}</dd><dd class="macro-stat-date">样本 ${esc(gar.sample_start)}–${esc(gar.sample_end)} (N=${gar.observations})</dd></div>
      </dl>`
    : '';

  root.innerHTML = `<section class="view research-page stability-view">
    ${viewHead({
      eyebrow: meta.eyebrow,
      title: '美国金融稳定监测',
      sub: '参照美联储《金融稳定报告》（FSR）四类脆弱性与 IMF Growth-at-Risk 左尾风险框架。',
      actions: `${asOfBadge(data.as_of)}<a class="btn small" href="#/macro">宏观研究</a>${briefLink}`,
    })}

    <div class="stab-banner" role="note">
      ${ui.icon('info', 15)}
      <span>${esc(data.disclaimer)}</span>
    </div>

    ${pillarCardsHtml}

    <section class="panel stab-panel">
      <div class="panel-head">
        <div class="panel-title">结构性脆弱性分位热力图（近 12 季度）<span class="sub">按各序列 10–20 年长历史计算脆弱性分位（P0–P100）· 数值越高代表放大冲击的脆弱性越强 · 点击任意指标展开原始序列</span></div>
        <div class="panel-actions">
          <div class="seg" data-stab-filter role="group" aria-label="筛选脆弱性类别">
            ${Object.entries(PILLAR_NAMES).map(([k, lbl]) => `<button type="button" data-filter="${k}" class="${k === 'all' ? 'active' : ''}">${k === 'all' ? '全部' : lbl.replace('脆弱性', '').replace('风险', '')}</button>`).join('')}
          </div>
        </div>
      </div>
      <div class="panel-body tight">
        <div class="stab-heat-legend">
          <span>脆弱性分位图例</span>
          <i class="is-p0">P0–30 温和</i>
          <i class="is-p30">P30–50 常态</i>
          <i class="is-p50">P50–70 偏高</i>
          <i class="is-p70">P70–85 显著</i>
          <i class="is-p85">≥P85 极值警戒</i>
        </div>
        <div class="table-wrap">
          <table class="stab-heat-table" data-stab-table></table>
        </div>
        <div class="stab-drawer" data-stab-drawer hidden></div>
      </div>
    </section>

    <div class="stab-two-col">
      <section class="panel stab-panel">
        <div class="panel-head">
          <div class="panel-title">OFR 金融压力指数 5 维分解 <span class="sub">Office of Financial Research 日频官方产出 · 拆解信用、估值、避险、融资与波动贡献</span></div>
        </div>
        <div class="panel-body tight">
          ${ofrStatsHtml}
          <div class="chart stab-chart" data-stab-ofr></div>
          <p class="macro-panel-note">来源：OFR Financial Stress Index（正值表示高于历史均值压力）与 Fed Board EBP。两项均为官方公开模型产出。</p>
        </div>
      </section>

      <section class="panel stab-panel">
        <div class="panel-head">
          <div class="panel-title">Growth-at-Risk（AER 2019 左尾分布）<span class="sub">金融条件 NFCI → 未来 4 季度实际 GDP 增速条件分位数估计（非点预测）</span></div>
        </div>
        <div class="panel-body tight">
          ${garStatsHtml}
          <div class="chart stab-chart" data-stab-gar></div>
          ${gar.available ? `<details class="stab-coeffs">
            <summary>模型回归系数与样本披露 <span>Q_τ(Δy_{t+4}) = α_τ + β_τ·NFCI_t + γ_τ·Δy_t</span></summary>
            <div class="table-wrap"><table class="mini-table">
              <thead><tr><th>分位数 τ</th><th>截距 α</th><th>NFCI 系数 β</th><th>当期 GDP 系数 γ</th></tr></thead>
              <tbody>${(gar.coefficients || []).map((c) => `<tr><td>${esc(c.tau)}</td><td>${fmtNum(c.intercept, 3)}</td><td class="${c.beta_nfci < 0 ? 'neg' : ''}">${fmtSigned(c.beta_nfci, 3)}</td><td>${fmtSigned(c.gamma_gdp, 3)}</td></tr>`).join('')}</tbody>
            </table></div>
            <p class="macro-panel-note">${esc(gar.note)}</p>
          </details>` : ''}
        </div>
      </section>
    </div>
  </section>`;

  const tableEl = $('[data-stab-table]', root);
  const drawerEl = $('[data-stab-drawer]', root);

  function renderTable() {
    const visible = activePillar === 'all' ? heatmap : heatmap.filter((r) => r.pillar === activePillar);
    const head = `<thead><tr>
      <th class="stab-col-name">指标（来源 / 频率与滞后）</th>
      <th>最新</th>
      <th>分位</th>
      ${quarters.map((q) => `<th>${esc(q.slice(2))}</th>`).join('')}
    </tr></thead>`;
    const body = visible.map((row) => {
      const selected = row.id === activeIndicatorId;
      return `<tr class="stab-row ${selected ? 'is-selected' : ''}" data-ind-id="${esc(row.id)}" tabindex="0" title="${esc(row.direction_note)}">
        <td class="stab-col-name">
          <strong>${esc(row.label)}</strong>
          <small>${esc(row.source)} · ${esc(row.freq)}（${esc(row.lag)}）</small>
        </td>
        <td class="stab-col-num">${esc(fmtVal(row.latest_value, row.digits, row.unit))}</td>
        <td class="stab-col-pct"><span class="stab-chip ${heatClass(row.latest_pct)}">${isNum(row.latest_pct) ? `P${fmtNum(row.latest_pct, 0)}` : '—'}</span></td>
        ${(row.quarters || []).map((cell) => `
          <td class="stab-cell ${heatClass(cell.pct)}" title="${esc(`${row.label} ${cell.q}：${fmtVal(cell.v, row.digits, row.unit)}${isNum(cell.pct) ? ` · P${fmtNum(cell.pct, 0)}` : ''}`)}">
            ${isNum(cell.pct) ? fmtNum(cell.pct, 0) : '·'}
          </td>`).join('')}
      </tr>`;
    }).join('');
    tableEl.innerHTML = `${head}<tbody>${body}</tbody>`;
  }

  function openDrawer(indId) {
    const row = byId.get(indId);
    if (!row || activeIndicatorId === indId) {
      activeIndicatorId = null;
      charts.clear($('[data-stab-drawer-chart]', drawerEl));
      drawerEl.hidden = true;
      renderTable();
      return;
    }
    activeIndicatorId = indId;
    renderTable();
    drawerEl.hidden = false;
    drawerEl.innerHTML = `
      <div class="stab-drawer-head">
        <div>
          <h4>${esc(row.label)} <span class="watch-badge tone-${esc(row.tone)}">${isNum(row.latest_pct) ? `脆弱性 P${fmtNum(row.latest_pct, 0)}` : '—'}</span></h4>
          <p>${esc(row.direction_note)} · 来源：${esc(row.source)} · 截至 ${esc(fmtDate(row.as_of))}（${esc(row.freq)} / ${esc(row.lag)}）</p>
        </div>
        <button type="button" class="btn small ghost" data-drawer-close>收起</button>
      </div>
      <div class="chart stab-drawer-chart" data-stab-drawer-chart></div>`;
    const chartHost = $('[data-stab-drawer-chart]', drawerEl);
    if (chartHost && (row.history || []).length >= 3) {
      charts.macroLine(chartHost, row.history, {
        name: row.label,
        unit: row.unit ? (row.unit === '%' ? '%' : ` ${row.unit}`) : '',
        digits: row.digits,
      });
    } else if (chartHost) {
      chartHost.innerHTML = ui.emptyState('暂无可绘历史序列', '该指标近期历史观测不足。');
    }
    $('[data-drawer-close]', drawerEl)?.addEventListener('click', () => openDrawer(indId));
  }

  function setFilter(next) {
    activePillar = next;
    $$('[data-stab-filter] button', root).forEach((b) => b.classList.toggle('active', b.dataset.filter === next));
    $$('[data-pillar-filter]', root).forEach((b) => {
      const on = b.dataset.pillarFilter === next;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    renderTable();
  }

  renderTable();

  const ofrHost = $('[data-stab-ofr]', root);
  if (ofrHost && !charts.ofrFsiChart(ofrHost, ofr.series || [])) {
    ofrHost.innerHTML = ui.emptyState('暂无 OFR FSI 数据', 'OFR 官方 CSV 当前不可达。');
  }
  const garHost = $('[data-stab-gar]', root);
  if (garHost && !charts.garFanChart(garHost, gar.series || [])) {
    garHost.innerHTML = ui.emptyState('暂无 Growth-at-Risk 分布', gar.note || '样本不足。');
  }

  $('[data-stab-filter]', root)?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (btn) setFilter(btn.dataset.filter);
  });
  $$('[data-pillar-filter]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.pillarFilter;
      setFilter(activePillar === target ? 'all' : target);
    });
  });
  tableEl.addEventListener('click', (e) => {
    const tr = e.target.closest('[data-ind-id]');
    if (tr) openDrawer(tr.dataset.indId);
  });
  tableEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const tr = e.target.closest('[data-ind-id]');
      if (tr) { e.preventDefault(); openDrawer(tr.dataset.indId); }
    }
  });
}
