import * as ui from '../ui.js';
import * as charts from '../charts.js';
import {
  $,
  $$,
  esc,
  fmtCompact,
  fmtDate,
  fmtInt,
  fmtMoneyCompact,
  fmtNum,
  fmtPct,
  fmtPrice,
  fmtSigned,
  isNum,
  tone,
} from '../utils.js';

function numTxt(v, d = 2, suffix = '') {
  return isNum(v) ? `${fmtNum(v, d)}${suffix}` : '—';
}

function signedTxt(v, d = 1, suffix = '') {
  return isNum(v) ? fmtSigned(v, d, suffix) : '—';
}

function computeTwoStageDcfPrice({ fcfBase, netDebt, shares, g5Pct, waccPct, gTermPct }) {
  if (!isNum(fcfBase) || fcfBase <= 0 || !isNum(shares) || shares <= 0) return null;
  const g5 = g5Pct / 100;
  const wacc = waccPct / 100;
  const gTerm = gTermPct / 100;
  if (wacc <= gTerm + 0.005) return null;
  let pv = 0;
  let fcf = Number(fcfBase);
  for (let yr = 1; yr <= 5; yr += 1) {
    fcf *= 1 + g5;
    pv += fcf / ((1 + wacc) ** yr);
  }
  for (let step = 1; step <= 5; step += 1) {
    const yr = 5 + step;
    const gFade = g5 + (gTerm - g5) * (step / 5);
    fcf *= 1 + gFade;
    pv += fcf / ((1 + wacc) ** yr);
  }
  const tv = (fcf * (1 + gTerm)) / (wacc - gTerm);
  pv += tv / ((1 + wacc) ** 10);
  const equity = pv - (Number(netDebt) || 0);
  return equity > 0 ? equity / Number(shares) : null;
}

function pillarsHtml(pillars = []) {
  if (!pillars.length) return '';
  return `<div class="sr-pillars" role="group" aria-label="五维个股投研框架">${pillars.map((p) => `
    <article class="sr-pillar tone-${esc(p.tone || 'neutral')}" ${p.id === 'trend' ? 'data-jump-tab="price" role="button" tabindex="0"' : ''}>
      <header>
        <span>${esc(p.title)}</span>
        <em class="watch-badge tone-${esc(p.tone || 'neutral')}">${esc(p.regime)}</em>
      </header>
      <strong>${esc(p.primary)}</strong>
      <p class="sr-pillar-sub">${esc(p.secondary)}</p>
      <p class="sr-pillar-watch">${esc(p.watch)}</p>
    </article>`).join('')}</div>`;
}

function valuationCard(val = {}, dcf = {}) {
  const tile = (label, value, sub = '', cls = '') => `
    <div class="sr-kv">
      <span>${esc(label)}</span>
      <b class="${esc(cls)}">${esc(value)}</b>
      ${sub ? `<em>${esc(sub)}</em>` : ''}
    </div>`;
  const evText = isNum(val.ev) ? fmtMoneyCompact(val.ev) : '—';
  const ndText = isNum(val.net_debt)
    ? `${val.net_debt < 0 ? '净现金 ' : '净负债 '}${fmtMoneyCompact(Math.abs(val.net_debt))}${isNum(val.ev_incl_leases) && isNum(val.operating_lease_liability) && val.operating_lease_liability > 0 ? ` · 含租赁 EV ${fmtMoneyCompact(val.ev_incl_leases)}` : ''}`
    : 'SEC 资产负债表';
  return `<section class="panel sr-panel">
    <div class="panel-head">
      <div class="panel-title">企业价值与机构估值倍数 <span class="sub">EV = 总市值 + 有息债 − 现金及短期投资${val.as_of ? ` · 财报截至 ${esc(val.as_of)}` : ''}</span></div>
    </div>
    <div class="panel-body tight">
      <div class="sr-kv-grid">
        ${tile('企业价值 EV', evText, ndText)}
        ${tile('EV / EBITDA', numTxt(val.ev_ebitda, 2, 'x'), `EV / EBIT ${numTxt(val.ev_ebit, 2, 'x')}`)}
        ${tile('EV / 营收', numTxt(val.ev_sales, 2, 'x'), `P / FCF ${numTxt(val.p_fcf, 1, 'x')}`)}
        ${tile('FCF 收益率', numTxt(val.fcf_yield, 2, '%'), `剔除 SBC ${numTxt(val.fcf_ex_sbc_yield, 2, '%')}`, val.fcf_yield >= 4 ? 'pos' : '')}
        ${tile('股东总回报率', numTxt(val.shareholder_yield, 2, '%'), '分红 + 回购 / 市值', val.shareholder_yield >= 3 ? 'pos' : '')}
        ${tile('盈利收益率 E/P', numTxt(val.earnings_yield, 2, '%'), isNum(val.ey_minus_rf) ? `较 10Y 美债 ${signedTxt(val.ey_minus_rf, 2, ' pp')}` : `10Y 美债 ${numTxt(val.rf_10y, 2, '%')}`)}
        ${tile('SBC / 营收占比', numTxt(val.sbc_to_revenue, 2, '%'), '股权激励稀释成本', isNum(val.sbc_to_revenue) && val.sbc_to_revenue > 10 ? 'neg' : '')}
        ${tile('净负债 / EBITDA', numTxt(val.net_debt_to_ebitda, 2, 'x'), isNum(val.pe_percentile) ? `行业 PE 分位 P${fmtNum(val.pe_percentile, 0)}` : '同业样本对照')}
      </div>
    </div>
  </section>`;
}

function waccCard(dcf = {}, lens = {}) {
  if (dcf.applicable === false) {
    const rim = lens.financial_rim;
    if (rim && (isNum(rim.roe) || isNum(rim.current_pb))) {
      return `<section class="panel sr-panel">
        <div class="panel-head"><div class="panel-title">金融企业剩余收益估值（P/B − ROE）<span class="sub">稳态公式 P/B = (ROE − g) / (Ke − g) · 永续 g = ${numTxt(rim.g, 1, '%')}</span></div></div>
        <div class="panel-body tight">
          <div class="sr-kv-grid sr-kv-grid--compact">
            <div class="sr-kv"><span>当前市净率 P/B</span><b>${numTxt(rim.current_pb, 2, 'x')}</b><em>市场现行账面倍数</em></div>
            <div class="sr-kv"><span>剩余收益理论 P/B</span><b>${numTxt(rim.fair_pb, 2, 'x')}</b><em>按当期 ROE ${numTxt(rim.roe, 1, '%')} 估算</em></div>
            <div class="sr-kv"><span>市场隐含永续 ROE</span><b>${numTxt(rim.implied_roe, 1, '%')}</b><em>当前 P/B 所需回报率</em></div>
            <div class="sr-kv"><span>CAPM 权益成本 Ke</span><b>${numTxt(rim.ke, 2, '%')}</b><em>高于 Ke 创造账面溢价</em></div>
          </div>
          <p class="sr-note">${esc(rim.note)}</p>
        </div>
      </section>`;
    }
    return `<section class="panel sr-panel">
      <div class="panel-head"><div class="panel-title">ROIC vs WACC 经济利润 <span class="sub">CAPM 资本成本与价值创造</span></div></div>
      <div class="panel-body">${ui.emptyState('金融企业口径不适用', dcf.note || '银行、保险机构建议使用 P/B-ROE 框架。')}</div>
    </section>`;
  }
  const roic = isNum(dcf.roic) ? Number(dcf.roic) : null;
  const wacc = isNum(dcf.wacc) ? Number(dcf.wacc) : null;
  const eva = isNum(dcf.eva_spread) ? Number(dcf.eva_spread) : null;
  const peak = Math.max(Math.abs(roic || 0), Math.abs(wacc || 0), 15);
  const roicPct = roic !== null ? Math.min(100, Math.max(4, (Math.max(0, roic) / peak) * 100)) : 0;
  const waccPct = wacc !== null ? Math.min(100, Math.max(4, (Math.max(0, wacc) / peak) * 100)) : 0;
  return `<section class="panel sr-panel">
    <div class="panel-head">
      <div class="panel-title">ROIC vs WACC 经济利润 <span class="sub">CAPM 实证 Beta · 10Y 无风险利率 ${numTxt(dcf.rf, 2, '%')} · ERP ${numTxt(dcf.erp, 1, '%')}</span></div>
    </div>
    <div class="panel-body tight">
      <div class="sr-eva-bars">
        <div class="sr-eva-row">
          <span>投入资本回报 ROIC</span>
          <div class="sr-bar-track"><i class="is-roic" style="width:${roicPct}%"></i></div>
          <b class="${roic !== null && wacc !== null ? (roic >= wacc ? 'pos' : 'neg') : ''}">${numTxt(roic, 2, '%')}</b>
        </div>
        <div class="sr-eva-row">
          <span>加权资本成本 WACC</span>
          <div class="sr-bar-track"><i class="is-wacc" style="width:${waccPct}%"></i></div>
          <b>${numTxt(wacc, 2, '%')}</b>
        </div>
      </div>
      <div class="sr-kv-grid sr-kv-grid--compact">
        <div class="sr-kv"><span>经济利差 (EVA)</span><b class="${tone(eva)}">${signedTxt(eva, 2, ' pp')}</b><em>ROIC − WACC</em></div>
        <div class="sr-kv"><span>权益成本 Ke</span><b>${numTxt(dcf.ke, 2, '%')}</b><em>β = ${numTxt(dcf.beta_used, 2)} · 权重 ${numTxt(dcf.weight_equity, 1, '%')}</em></div>
        <div class="sr-kv"><span>税后债务成本 Kd</span><b>${numTxt(dcf.kd_after, 2, '%')}</b><em>有效税率 ${numTxt(dcf.tax_rate, 1, '%')} · 权重 ${numTxt(dcf.weight_debt, 1, '%')}</em></div>
        <div class="sr-kv"><span>基准自由现金流</span><b>${isNum(dcf.fcf_base) ? fmtMoneyCompact(dcf.fcf_base) : '—'}</b><em>最近完整财年 SEC FCF</em></div>
      </div>
    </div>
  </section>`;
}

function dcfPanel(dcf = {}) {
  if (!dcf.available || dcf.applicable === false || !isNum(dcf.fcf_base) || dcf.fcf_base <= 0) {
    return `<section class="panel sr-panel span-full">
      <div class="panel-head"><div class="panel-title">反推 DCF 市场隐含预期与敏感性矩阵 <span class="sub">Expectations Investing 两阶段现金流框架</span></div></div>
      <div class="panel-body">${ui.emptyState('当前标的不适用 FCF 折现模型', dcf.note || '最近财年自由现金流非正或缺失，无法构建两阶段 FCF 估值敏感性矩阵。')}</div>
    </section>`;
  }
  const g5Init = isNum(dcf.base_g5_pct) ? Number(dcf.base_g5_pct) : 8.0;
  const waccInit = isNum(dcf.wacc) ? Number(dcf.wacc) : 9.0;
  const gTermInit = isNum(dcf.terminal_g_pct) ? Number(dcf.terminal_g_pct) : 2.5;
  const curPrice = Number(dcf.current_price) || 0;
  const gAxis = dcf.g_axis || [];
  const wAxis = dcf.wacc_axis || [];
  const matrix = dcf.matrix || [];
  const cellTone = (upside) => {
    if (!isNum(upside)) return '';
    if (upside >= 15) return 'is-rich-up';
    if (upside >= 0) return 'is-up';
    if (upside <= -15) return 'is-rich-down';
    return 'is-down';
  };
  return `<section class="panel sr-panel span-full" data-dcf-panel>
    <div class="panel-head">
      <div class="panel-title">反推 DCF 隐含预期与交互式敏感性矩阵 <span class="sub">以当前企业价值反推市场隐含 5 年 FCF 增速，并实时压力测试 WACC 与增长假设</span></div>
    </div>
    <div class="panel-body tight">
      <div class="sr-dcf-layout">
        <div class="sr-dcf-left">
          <div class="sr-dcf-headline">
            <div><span>市场隐含 5Y FCF 增速</span><strong class="${isNum(dcf.expectation_gap_pct) && dcf.expectation_gap_pct > 8 ? 'neg' : ''}">${numTxt(dcf.implied_g5_pct, 1, '%')}</strong><em>按 WACC ${numTxt(waccInit, 2, '%')}、永续 ${numTxt(gTermInit, 1, '%')} 反推</em></div>
            <div><span>历史 FCF / 营收 CAGR</span><strong>${numTxt(dcf.hist_fcf_cagr, 1, '%')} / ${numTxt(dcf.hist_rev_cagr, 1, '%')}</strong><em>SEC 多财年实际复合增速</em></div>
            <div><span>交互压力测试估值</span><strong data-dcf-fair>${fmtPrice(dcf.base_fair_price)}</strong><em data-dcf-upside class="${tone(dcf.base_fair_price && curPrice ? (dcf.base_fair_price / curPrice - 1) * 100 : null)}">${dcf.base_fair_price && curPrice ? `较现价 ${fmtPct((dcf.base_fair_price / curPrice - 1) * 100, 1)}` : '拖动下方滑块即时重算'}</em></div>
          </div>
          <div class="sr-dcf-sliders">
            <label><span>前 5 年 FCF 复合增速 (g₅)<b data-dcf-label="g5">${g5Init.toFixed(1)}%</b></span><input type="range" data-dcf-slider="g5" min="-5" max="35" step="0.5" value="${g5Init}"></label>
            <label><span>加权资本成本 (WACC)<b data-dcf-label="wacc">${waccInit.toFixed(2)}%</b></span><input type="range" data-dcf-slider="wacc" min="5.5" max="15" step="0.25" value="${waccInit}"></label>
            <label><span>永续增长率 (g∞)<b data-dcf-label="gterm">${gTermInit.toFixed(1)}%</b></span><input type="range" data-dcf-slider="gterm" min="1.0" max="4.0" step="0.25" value="${gTermInit}"></label>
          </div>
          <p class="sr-note">${esc(dcf.note || '')}</p>
        </div>
        <div class="sr-dcf-right">
          <div class="sr-matrix-title">5×5 估值敏感性矩阵（WACC × 永续增速 g · 基准 g₅ = ${g5Init.toFixed(1)}%）</div>
          <div class="table-wrap">
            <table class="sr-dcf-table">
              <thead><tr><th>WACC \ g∞</th>${gAxis.map((g) => `<th>${g.toFixed(1)}%</th>`).join('')}</tr></thead>
              <tbody>${matrix.map((row, ri) => `<tr>
                <th>${wAxis[ri]?.toFixed(2)}%</th>
                ${row.map((cell) => {
                  const isBase = Math.abs(cell.wacc - waccInit) < 0.05 && Math.abs(cell.g - gTermInit) < 0.05;
                  return `<td class="${cellTone(cell.upside_pct)}${isBase ? ' is-base' : ''}"><b>${isNum(cell.price) ? fmtPrice(cell.price) : '—'}</b><small>${isNum(cell.upside_pct) ? fmtPct(cell.upside_pct, 0) : ''}</small></td>`;
                }).join('')}
              </tr>`).join('')}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  </section>`;
}


function forensicsSection(piotroski = {}, altman = {}, beneish = {}) {
  const fRows = (piotroski.criteria || []).map((c) => {
    const cls = c.passed === true ? 'is-pass' : c.passed === false ? 'is-fail' : 'is-na';
    const mark = c.passed === true ? '通过' : c.passed === false ? '未达' : '缺项';
    return `<div class="sr-f-row ${cls}">
      <span class="sr-f-group">${esc(c.group)}</span>
      <span class="sr-f-label">${esc(c.label)}</span>
      <span class="sr-f-val">${esc(c.current)}${c.prior && c.prior !== '—' ? ` <small>vs ${esc(c.prior)}</small>` : ''}</span>
      <em class="sr-f-tag ${cls}">${mark}</em>
    </div>`;
  }).join('');

  const zBody = altman.available
    ? `<div class="sr-score-head">
        <strong>${numTxt(altman.score, 2)}</strong>
        <span class="watch-badge tone-${esc(altman.tone || 'neutral')}">${esc(altman.zone)}</span>
      </div>
      <div class="sr-comp-list">${(altman.components || []).map((item) => `
        <div><span><b>${esc(item.code)}</b> ${esc(item.label)} (×${item.weight})</span><em>${numTxt(item.raw, 3)}</em><strong>${signedTxt(item.contrib, 2)}</strong></div>`).join('')}
      </div>`
    : `<p class="sr-empty-note">${esc(altman.note || altman.zone || '样本不足')}</p>`;

  const mBody = beneish.available
    ? `<div class="sr-score-head">
        <strong>${numTxt(beneish.score, 2)}</strong>
        <span class="watch-badge tone-${esc(beneish.tone || 'neutral')}">${esc(beneish.flag)}</span>
      </div>
      <div class="sr-m-grid">${(beneish.indices || []).map((idx) => `
        <div class="${idx.observed ? '' : 'is-imputed'}" title="${esc(idx.label)}${idx.observed ? '' : '（缺项按中性 1.0 处理）'}">
          <span>${esc(idx.code)}</span><b>${numTxt(idx.value, idx.code === 'TATA' ? 3 : 2)}</b><small>${esc(idx.label)}</small>
        </div>`).join('')}
      </div>`
    : `<p class="sr-empty-note">${esc(beneish.note || beneish.flag || '需至少两年年报')}</p>`;

  return `<div class="sr-forensics-grid">
    <section class="panel sr-panel">
      <div class="panel-head">
        <div class="panel-title">Piotroski F-Score（2000） <span class="sub">9 项会计质量与运营效率逐条核验${piotroski.date ? ` · 截至 ${esc(piotroski.date)}` : ''}</span></div>
        <div class="panel-actions">
          <span class="sr-score-pill tone-${esc(piotroski.tone || 'neutral')}">${piotroski.available ? `${piotroski.score} / ${piotroski.max_score}` : '—'}</span>
        </div>
      </div>
      <div class="panel-body tight">
        ${fRows ? `<div class="sr-f-list">${fRows}</div>` : ui.emptyState('暂无 Piotroski 评分', '缺少最近两期 SEC 10-K 年报字段。')}
      </div>
    </section>
    <div class="sr-forensics-side">
      <section class="panel sr-panel">
        <div class="panel-head"><div class="panel-title">Altman Z-Score（1968） <span class="sub">破产与财务困境预警模型 · &gt;2.99 安全 / &lt;1.81 警戒</span></div></div>
        <div class="panel-body tight">${zBody}</div>
      </section>
      <section class="panel sr-panel">
        <div class="panel-head"><div class="panel-title">Beneish M-Score（1999） <span class="sub">8 因子盈余操纵取证 · 阈值 −1.78</span></div></div>
        <div class="panel-body tight">${mBody}</div>
      </section>
    </div>
  </div>`;
}

function dupontAndFactorSection(dupont = {}, risk = {}, symbol = '') {
  const dupRows = (dupont.rows || []).map((r) => `<tr>
    <td>${esc(r.year)}</td>
    <td><b>${numTxt(r.roe, 1, '%')}</b></td>
    <td>${numTxt(r.tax_burden, 2)}</td>
    <td>${numTxt(r.interest_burden, 2)}</td>
    <td>${numTxt(r.operating_margin, 1, '%')}</td>
    <td>${numTxt(r.asset_turnover, 2, 'x')}</td>
    <td>${numTxt(r.equity_multiplier, 2, 'x')}</td>
  </tr>`).join('');

  return `<div class="sr-two-col">
    <section class="panel sr-panel">
      <div class="panel-head">
        <div class="panel-title">五因子杜邦 ROE 分解 <span class="sub">${esc(dupont.driver || 'ROE = 税负 × 利息 × 营业利润率 × 周转率 × 权益乘数')}</span></div>
      </div>
      <div class="panel-body tight">
        <div class="chart sr-chart" data-sr-dupont></div>
        ${dupRows ? `<div class="table-wrap sr-dupont-wrap"><table class="mini-table sr-dupont-table">
          <thead><tr><th>财年</th><th>ROE</th><th>税负</th><th>利息</th><th>营业率</th><th>周转</th><th>杠杆</th></tr></thead>
          <tbody>${dupRows}</tbody>
        </table></div>` : ''}
      </div>
    </section>
    <section class="panel sr-panel">
      <div class="panel-head">
        <div class="panel-title">CAPM 风险因子与相对强弱（vs SPY） <span class="sub">近 1 年共同交易日回归 · 含 Jegadeesh-Titman 12−1M 动量</span></div>
      </div>
      <div class="panel-body tight">
        <div class="sr-kv-grid sr-kv-grid--compact">
          <div class="sr-kv"><span>CAPM Beta (β)</span><b>${numTxt(risk.beta, 2)}</b><em>R² ${numTxt(risk.r2_spy, 2)} · 相关 ${numTxt(risk.corr_spy, 2)}</em></div>
          <div class="sr-kv"><span>年化 Alpha (α)</span><b class="${tone(risk.alpha_ann)}">${signedTxt(risk.alpha_ann, 1, '%')}</b><em>相对 CAPM 基准</em></div>
          <div class="sr-kv"><span>Sharpe / Sortino</span><b>${numTxt(risk.sharpe, 2)} / ${numTxt(risk.sortino, 2)}</b><em>Calmar ${numTxt(risk.calmar, 2)}</em></div>
          <div class="sr-kv"><span>年化波动 / 特质波动</span><b>${numTxt(risk.vol_ann, 1, '%')} / ${numTxt(risk.idio_vol_ann, 1, '%')}</b><em>最大回撤 ${numTxt(risk.max_drawdown, 1, '%')}</em></div>
          <div class="sr-kv"><span>12−1M 学术动量</span><b class="${tone(risk.mom_12_1)}">${signedTxt(risk.mom_12_1, 1, '%')}</b><em>剔除近 1 月反转效应</em></div>
          <div class="sr-kv"><span>超额收益（20D / 60D）</span><b class="${tone(risk.excess_60d)}">${signedTxt(risk.excess_20d, 1, '%')} / ${signedTxt(risk.excess_60d, 1, '%')}</b><em>1Y 超额 ${signedTxt(risk.excess_1y, 1, '%')}</em></div>
        </div>
        <div class="chart sr-chart sr-chart--rs" data-sr-rs></div>
      </div>
    </section>
  </div>`;
}

function pitAndTsrSection(pitBands = {}, tsr = {}) {
  const keys = Object.keys(pitBands.bands || {});
  const labels = { pe: 'P/E', pfcf: 'P/FCF', pb: 'P/B' };
  const activeKey = pitBands.default_key || keys[0] || 'pe';
  const bandSwitch = keys.length > 1
    ? `<div class="seg" data-pit-switch role="group" aria-label="历史估值带口径">${keys.map((k) => `<button type="button" data-pit-key="${k}" class="${k === activeKey ? 'active' : ''}">${labels[k] || k.toUpperCase()}</button>`).join('')}</div>`
    : '';
  return `<div class="sr-two-col">
    <section class="panel sr-panel">
      <div class="panel-head">
        <div class="panel-title">Point-in-Time 历史估值带 <span class="sub">严格按 SEC 申报日（filed ≤ 交易日）构造 · 零前视偏差</span></div>
        <div class="panel-actions">${bandSwitch}</div>
      </div>
      <div class="panel-body tight">
        <div class="sr-kv-grid sr-kv-grid--compact" data-pit-stats></div>
        <div class="chart sr-chart" data-sr-pit></div>
        <p class="sr-note">${esc(pitBands.note || '')}</p>
      </div>
    </section>
    <section class="panel sr-panel">
      <div class="panel-head">
        <div class="panel-title">股东回报 TSR 对数分解 <span class="sub">${tsr.available ? `${esc(tsr.start_date)} 至 ${esc(tsr.end_date)}（${tsr.years} 年 · 价格 CAGR ${signedTxt(tsr.price_cagr, 1, '%')}）` : '营收增长 + 净利率变化 + 股本缩减 + 估值扩张'}</span></div>
      </div>
      <div class="panel-body tight">
        <div class="chart sr-chart sr-chart--tsr" data-sr-tsr></div>
        <p class="sr-note">${esc(tsr.note || '需要至少 2 个正盈利财年及对应复权行情才能进行对数回报归因。')}</p>
      </div>
    </section>
  </div>`;
}

function creditAndLensSection(lens = {}) {
  const mat = lens.debt_maturity || [];
  const matPeak = Math.max(...mat.map((m) => Number(m.amount) || 0), 1);
  const restateCount = lens.restatements?.count || 0;
  const tagAudit = Object.entries(lens.tag_audit || {});
  const tiles = [];
  if (!lens.is_financial) {
    tiles.push(`<div class="sr-kv"><span>有形投入资本 ROIC</span><b>${numTxt(lens.roic_ex_goodwill, 1, '%')}</b><em>剔除商誉 · McKinsey 口径</em></div>`);
    tiles.push(`<div class="sr-kv"><span>3 年增量 ROIC</span><b class="${tone(lens.incremental_roic_3y)}">${numTxt(lens.incremental_roic_3y, 1, '%')}</b><em>ΔNOPAT / Δ投入资本</em></div>`);
    tiles.push(`<div class="sr-kv"><span>经营租赁负债 (ASC 842)</span><b>${isNum(lens.operating_lease_liability) ? fmtMoneyCompact(lens.operating_lease_liability) : '—'}</b><em>计入含租赁 EV 与杠杆</em></div>`);
    tiles.push(`<div class="sr-kv"><span>有息债务 / 权益</span><b>${numTxt(lens.debt_to_equity, 2, 'x')}</b><em>总负债 / 权益 ${numTxt(lens.liabilities_to_equity, 2, 'x')}</em></div>`);
  }
  if (isNum(lens.rpo) || isNum(lens.deferred_revenue)) {
    tiles.push(`<div class="sr-kv"><span>剩余履约义务 RPO</span><b>${isNum(lens.rpo) ? fmtMoneyCompact(lens.rpo) : '—'}</b><em>${isNum(lens.rpo_to_revenue) ? `占年营收 ${fmtNum(lens.rpo_to_revenue, 0)}%` : '合同在手积压'}</em></div>`);
    tiles.push(`<div class="sr-kv"><span>合同负债 / 递延收入</span><b>${isNum(lens.deferred_revenue) ? fmtMoneyCompact(lens.deferred_revenue) : '—'}</b><em>预收现金流能见度</em></div>`);
  }
  const restateBadge = `<span class="watch-badge tone-${restateCount > 0 ? 'warning' : 'ok'}">${restateCount > 0 ? `检测到 ${restateCount} 项财报重述` : '无重大营收/净利重述'}</span>`;
  if (!tiles.length && !mat.length && !tagAudit.length) return '';
  return `<section class="panel sr-panel">
    <div class="panel-head">
      <div class="panel-title">资本效率、债务到期结构与 XBRL 审计 <span class="sub">剔除商誉 ROIC、经营租赁、RPO 合同积压与未来 5 年本金到期墙</span></div>
      <div class="panel-actions">${restateBadge}</div>
    </div>
    <div class="panel-body tight">
      <div class="sr-two-col">
        <div>
          ${tiles.length ? `<div class="sr-kv-grid sr-kv-grid--compact">${tiles.join('')}</div>` : '<p class="sr-empty-note">金融企业适用专属账面回报与资本充足框架。</p>'}
          ${tagAudit.length ? `<details class="sr-tag-audit"><summary>查看核心 XBRL 科目来源（点击核对原始 GAAP Tag）</summary><div class="sr-tag-list">${tagAudit.map(([k, v]) => `<span><b>${esc(k)}</b><code>${esc(v)}</code></span>`).join('')}</div></details>` : ''}
        </div>
        <div>
          <div class="sr-matrix-title">未来 5 年长期债务本金到期墙（SEC 10-K 附注）</div>
          ${mat.length ? `<div class="sr-mat-bars">${mat.map((m) => {
            const w = Math.max(4, Math.min(100, (Number(m.amount) || 0) / matPeak * 100));
            return `<div class="sr-mat-row"><span>${esc(m.year)}</span><div class="sr-bar-track"><i class="is-roic" style="width:${w}%"></i></div><b>${fmtMoneyCompact(m.amount)}</b></div>`;
          }).join('')}</div>` : '<p class="sr-empty-note">公司 10-K 未单独披露未来 5 年分年本金到期 XBRL 附注（或无重大长期债券）。</p>'}
        </div>
      </div>
    </div>
  </section>`;
}

function thesisStorageKey(symbol) {
  return `starmap.thesis.v1.${String(symbol || '').toUpperCase()}`;
}

function readThesis(symbol) {
  try {
    return JSON.parse(localStorage.getItem(thesisStorageKey(symbol))) || {};
  } catch {
    return {};
  }
}

function thesisTrackerHtml(symbol, data) {
  const saved = readThesis(symbol);
  const val = data.valuation || {};
  const dcf = data.dcf || {};
  const pio = data.piotroski || {};
  const restate = data.sector_lens?.restatements?.count || 0;
  return `<section class="panel sr-panel" data-thesis-panel>
    <div class="panel-head">
      <div class="panel-title">买方研究论点卡（Thesis Tracker）<span class="sub">记录核心论点、市场预期差与证伪条件（本机持久保存，支持一键导出 Markdown 备忘录）</span></div>
      <div class="panel-actions">
        <button type="button" class="btn small ghost" data-thesis-export>${ui.icon('download', 13)}导出 Markdown</button>
        <button type="button" class="btn small primary" data-thesis-save>${ui.icon('check', 13)}保存论点</button>
      </div>
    </div>
    <div class="panel-body tight">
      <div class="sr-thesis-kpis">
        <span>EV/EBITDA <b>${numTxt(val.ev_ebitda, 2, 'x')}</b></span>
        <span>FCF 收益率 <b>${numTxt(val.fcf_yield, 2, '%')}</b></span>
        <span>ROIC <b>${numTxt(dcf.roic, 1, '%')}</b></span>
        <span>隐含 5Y 增速 <b>${numTxt(dcf.implied_g5_pct, 1, '%')}</b></span>
        <span>F-Score <b>${pio.available ? `${pio.score}/${pio.max_score}` : '—'}</b></span>
        <span>财报重述 <b>${restate} 项</b></span>
      </div>
      <div class="sr-thesis-grid">
        <label><span>核心投资论点</span><textarea class="input sr-textarea" rows="2" data-thesis-field="core" placeholder="例如：高粘性生态与服务占比提升驱动 ROIC 长期高于资本成本…">${esc(saved.core || '')}</textarea></label>
        <label><span>市场预期差（Variant Perception）</span><textarea class="input sr-textarea" rows="2" data-thesis-field="variant" placeholder="市场当前隐含什么预期？你的判断哪里与共识不同？">${esc(saved.variant || '')}</textarea></label>
        <label><span>关键催化剂与跟踪 KPI</span><textarea class="input sr-textarea" rows="2" data-thesis-field="catalyst" placeholder="例如：云业务 RPO 增速 >20%、毛利率维持 45% 以上…">${esc(saved.catalyst || '')}</textarea></label>
        <label><span>证伪触发条件（何时认错退出）</span><textarea class="input sr-textarea" rows="2" data-thesis-field="falsify" placeholder="例如：连续两季营收增速转负或 ROIC 跌破 WACC…">${esc(saved.falsify || '')}</textarea></label>
      </div>
    </div>
  </section>`;
}

export function renderPositioning(host, payload) {
  if (!host) return;
  if (!payload) {
    host.innerHTML = ui.emptyState('筹码与期权数据暂不可用', 'SEC Form 4 与 Cboe 期权链当前未能返回。');
    return;
  }
  const ins = payload.insiders?.summary;
  const insTrades = (payload.insiders?.transactions || [])
    .filter((t) => (t.code === 'P' || t.code === 'S') && isNum(t.value) && t.value > 0)
    .slice(0, 6);
  const opt = payload.options;
  const flow = payload.capital_flow;
  const shortInt = payload.short_interest;

  const insiderHtml = ins
    ? `<div class="sr-kv-grid sr-kv-grid--compact">
        <div class="sr-kv"><span>12M 内部人净买卖</span><b class="${tone(ins.net_value)}">${fmtMoneyCompact(ins.net_value)}</b><em>买 ${fmtMoneyCompact(ins.buy_value)} · 卖 ${fmtMoneyCompact(ins.sell_value)}</em></div>
        <div class="sr-kv"><span>参与高管 / 董事</span><b>${ins.buy_insiders} 买 / ${ins.sell_insiders} 卖</b><em>共 ${ins.insiders} 位申报人</em></div>
        <div class="sr-kv"><span>内部人买入均价</span><b>${isNum(ins.avg_buy_price) ? fmtPrice(ins.avg_buy_price) : '—'}</b><em>${isNum(ins.vs_price_pct) ? `现价较均价 ${signedTxt(ins.vs_price_pct, 1, '%')}` : '无公开市场买入'}</em></div>
        <div class="sr-kv"><span>集群买入信号</span><b>${ins.clusters?.length ? `${ins.clusters[0].insiders} 人集群` : '无'}</b><em>30 日内 ≥3 人公开买入</em></div>
      </div>
      ${insTrades.length ? `<table class="mini-table sr-pos-table"><thead><tr><th>日期</th><th>申报人</th><th>性质</th><th>动作</th><th>金额</th></tr></thead><tbody>
        ${insTrades.map((t) => {
          const isPlan = String(t.role || '').includes('10b5-1');
          const roleClean = String(t.role || '').replace('·10b5-1', '');
          return `<tr>
          <td>${esc(fmtDate(t.date, 'short'))}</td>
          <td title="${esc(t.title || t.name)}">${esc(t.name)}</td>
          <td>${esc(roleClean)} <span class="sr-plan-tag ${isPlan ? 'is-plan' : 'is-opp'}">${isPlan ? '10b5-1' : '机会型'}</span></td>
          <td class="${t.code === 'P' ? 'pos' : 'neg'}">${t.code === 'P' ? '公开买入' : '公开卖出'}</td>
          <td>${fmtMoneyCompact(t.value)}</td>
        </tr>`;
        }).join('')}
      </tbody></table>` : '<p class="sr-empty-note">近 12 个月以激励授予/行权为主，无大额公开市场买卖。</p>'}`
    : '<p class="sr-empty-note">暂未获取到 SEC Form 4 内部人交易记录（可能因 EDGAR 限流或 ETF / 海外发行人不适用）。</p>';

  const optHtml = opt
    ? `<div class="sr-kv-grid sr-kv-grid--compact">
        <div class="sr-kv"><span>30D 隐含波动率 IV30</span><b>${numTxt(opt.iv30 ?? opt.atm_iv, 1, '%')}</b><em>参考到期 ${esc(opt.expiry || '—')} (${opt.dte ?? '—'}D)</em></div>
        <div class="sr-kv"><span>期权隐含波动区间</span><b>±${numTxt(opt.expected_move_pct, 1, '%')}</b><em>±${isNum(opt.expected_move) ? fmtPrice(opt.expected_move) : '—'} · 跨式 ${numTxt(opt.straddle_pct, 1, '%')}</em></div>
        <div class="sr-kv"><span>25Δ 偏度 (Put−Call)</span><b class="${isNum(opt.skew) && opt.skew > 5 ? 'neg' : ''}">${signedTxt(opt.skew, 1, ' pp')}</b><em>Put ${numTxt(opt.skew_put_iv, 1, '%')} / Call ${numTxt(opt.skew_call_iv, 1, '%')}</em></div>
        <div class="sr-kv"><span>Put / Call OI 持仓比</span><b>${numTxt(opt.put_call_oi, 2)}</b><em>成交量比 ${numTxt(opt.put_call_volume, 2)} · Cboe 延迟链</em></div>
      </div>`
    : '<p class="sr-empty-note">Cboe 延迟期权链暂未返回该标的合约。</p>';

  const flowLast5 = flow?.main ? flow.main.slice(-5).filter(isNum).reduce((a, b) => a + b, 0) : null;
  const flowLast20 = flow?.main ? flow.main.slice(-20).filter(isNum).reduce((a, b) => a + b, 0) : null;
  const extraBits = [];
  if (flow) {
    extraBits.push(`<div class="sr-kv"><span>近 5 日主力净流</span><b class="${tone(flowLast5)}">${fmtMoneyCompact(flowLast5)}</b><em>近 20 日 ${fmtMoneyCompact(flowLast20)} · 连${(flow.streak || 0) >= 0 ? '入' : '出'} ${Math.abs(flow.streak || 0)} 日</em></div>`);
  }
  if (shortInt?.latest) {
    extraBits.push(`<div class="sr-kv"><span>空头股数 / 回补天数</span><b>${fmtCompact(shortInt.latest.short_interest)} · ${numTxt(shortInt.latest.days_to_cover, 1)} 天</b><em>截至 ${esc(shortInt.latest.date || '—')}</em></div>`);
  }

  host.innerHTML = `<div class="sr-two-col">
    <section class="panel sr-panel">
      <div class="panel-head"><div class="panel-title">SEC Form 4 内部人交易 <span class="sub">近 12 个月高管与董事公开市场买卖（剔除期权行权噪声）</span></div></div>
      <div class="panel-body tight">${insiderHtml}</div>
    </section>
    <section class="panel sr-panel">
      <div class="panel-head"><div class="panel-title">期权隐含预期与资金筹码 <span class="sub">Cboe 延迟期权链定价 · 主力资金流与空头兴趣</span></div></div>
      <div class="panel-body tight">
        ${optHtml}
        ${extraBits.length ? `<div class="sr-kv-grid ${extraBits.length === 1 ? 'sr-kv-grid--single' : 'sr-kv-grid--compact'}" style="margin-top:10px">${extraBits.join('')}</div>` : ''}
      </div>
    </section>
  </div>`;
}

export function renderStockResearch(host, data, { symbol, onJumpTab } = {}) {
  if (!host || !data) return;
  charts.clear($('[data-sr-dupont]', host));
  charts.clear($('[data-sr-rs]', host));
  charts.clear($('[data-sr-pit]', host));
  charts.clear($('[data-sr-tsr]', host));
  host.innerHTML = `
    ${pillarsHtml(data.pillars)}
    <div class="sr-two-col">
      ${valuationCard(data.valuation, data.dcf)}
      ${waccCard(data.dcf, data.sector_lens)}
    </div>
    ${pitAndTsrSection(data.pit_bands, data.tsr)}
    ${dcfPanel(data.dcf)}
    ${creditAndLensSection(data.sector_lens)}
    ${forensicsSection(data.piotroski, data.altman, data.beneish)}
    ${dupontAndFactorSection(data.dupont, data.factor_risk, symbol)}
    <div data-sr-positioning>
      <section class="panel sr-panel"><div class="panel-body">${ui.loadingInline('正在读取 SEC Form 4 内部人交易与 Cboe 期权隐含定价…')}</div></section>
    </div>
    ${thesisTrackerHtml(symbol, data)}
    <details class="macro-method sr-method">
      <summary>个股投研框架方法论与学术文献口径 <span>PIT 估值带 · TSR 分解 · Piotroski · Altman · Beneish · DuPont · CAPM · Reverse DCF</span></summary>
      <div>
        <p class="macro-method-note">${esc(data.methodology_note || '')}</p>
      </div>
    </details>`;

  // Render PIT Historical Valuation Band with interactive multiple switch
  const pitBands = data.pit_bands || {};
  const pitHost = $('[data-sr-pit]', host);
  const pitStats = $('[data-pit-stats]', host);
  const renderPit = (key) => {
    const band = (pitBands.bands || {})[key];
    $$('[data-pit-key]', host).forEach((b) => b.classList.toggle('active', b.dataset.pitKey === key));
    if (!band) {
      if (pitStats) pitStats.innerHTML = '';
      if (pitHost) pitHost.innerHTML = ui.emptyState('暂无 PIT 历史估值带', '需要正盈利/正现金流的历史 SEC 申报记录与日线行情。');
      return;
    }
    if (pitStats) {
      pitStats.innerHTML = `
        <div class="sr-kv"><span>当前 ${esc(band.label)}</span><b>${numTxt(band.current, 2, 'x')}</b><em>历史分位 P${fmtNum(band.percentile, 0)}（${esc(band.start)} 起）</em></div>
        <div class="sr-kv"><span>中位数 / ±1σ 通道</span><b>${numTxt(band.median, 2, 'x')}</b><em>${numTxt(band.minus_1sd, 1, 'x')} ~ ${numTxt(band.plus_1sd, 1, 'x')}（${band.observations} 周）</em></div>`;
    }
    charts.clear(pitHost);
    if (pitHost && !charts.valuationBandChart(pitHost, band)) {
      pitHost.innerHTML = ui.emptyState('估值带样本不足', '可用正值观察点不足 12 周。');
    }
  };
  renderPit(pitBands.default_key || Object.keys(pitBands.bands || {})[0]);
  $('[data-pit-switch]', host)?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pit-key]');
    if (btn) renderPit(btn.dataset.pitKey);
  });

  const tsrEl = $('[data-sr-tsr]', host);
  if (tsrEl && !charts.tsrDecompositionChart(tsrEl, data.tsr?.items || [])) {
    tsrEl.innerHTML = ui.emptyState('暂无 TSR 回报分解', '起止期需均为正净利润且具备完整复权日线。');
  }

  const dupEl = $('[data-sr-dupont]', host);
  if (dupEl && !charts.dupontChart(dupEl, data.dupont?.rows || [])) {
    dupEl.innerHTML = ui.emptyState('暂无杜邦分解数据', '需要至少 1 个完整财年的 SEC XBRL 利润表与资产负债表。');
  }
  const rsEl = $('[data-sr-rs]', host);
  if (rsEl && !charts.relativeStrengthChart(rsEl, data.factor_risk?.rs_series || [], symbol)) {
    rsEl.innerHTML = ui.emptyState('暂无相对强弱序列', '个股与 SPY 共同交易日不足。');
  }

  // Buy-Side Thesis Tracker save & Markdown export
  const thesisPanel = $('[data-thesis-panel]', host);
  if (thesisPanel) {
    const collectThesis = () => {
      const out = {};
      $$('[data-thesis-field]', thesisPanel).forEach((el) => { out[el.dataset.thesisField] = el.value.trim(); });
      out.updated_at = new Date().toISOString().slice(0, 16).replace('T', ' ');
      return out;
    };
    $('[data-thesis-save]', thesisPanel)?.addEventListener('click', () => {
      try {
        localStorage.setItem(thesisStorageKey(symbol), JSON.stringify(collectThesis()));
        ui.toast(`已保存 ${symbol} 投研论点卡`, 'success', 1800);
      } catch {
        ui.toast('浏览器本地存储不可用', 'warn');
      }
    });
    $('[data-thesis-export]', thesisPanel)?.addEventListener('click', () => {
      const th = collectThesis();
      const val = data.valuation || {};
      const dcf = data.dcf || {};
      const md = [
        `# ${symbol} 投研备忘录（STARMAP）`,
        ``,
        `> 数据截止：${data.as_of || '—'} · SEC 财报截至：${data.sec_as_of || '—'} · 仅供研究参考`,
        ``,
        `## 一、核心定量锚点`,
        `- EV/EBITDA: ${numTxt(val.ev_ebitda, 2, 'x')} | EV/EBIT: ${numTxt(val.ev_ebit, 2, 'x')} | FCF 收益率: ${numTxt(val.fcf_yield, 2, '%')} (剔除 SBC: ${numTxt(val.fcf_ex_sbc_yield, 2, '%')})`,
        `- ROIC: ${numTxt(dcf.roic, 2, '%')} | WACC: ${numTxt(dcf.wacc, 2, '%')} | 市场隐含 5Y FCF CAGR: ${numTxt(dcf.implied_g5_pct, 1, '%')}`,
        `- Piotroski F-Score: ${data.piotroski?.available ? `${data.piotroski.score}/${data.piotroski.max_score}` : '—'} | Altman Z: ${numTxt(data.altman?.score, 2)} | Beneish M: ${numTxt(data.beneish?.score, 2)}`,
        ``,
        `## 二、核心投资论点`,
        th.core || '（待补充）',
        ``,
        `## 三、市场预期差（Variant Perception）`,
        th.variant || '（待补充）',
        ``,
        `## 四、催化剂与跟踪 KPI`,
        th.catalyst || '（待补充）',
        ``,
        `## 五、证伪触发条件`,
        th.falsify || '（待补充）',
      ].join('\n');
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Starmap-${symbol}-Thesis-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      ui.toast('已导出 Markdown 投研备忘录', 'success', 1800);
    });
  }

  // Interactive client-side DCF stress-test sliders (zero server roundtrip)
  const dcfWrap = $('[data-dcf-panel]', host);
  const dcf = data.dcf || {};
  if (dcfWrap && dcf.available && isNum(dcf.fcf_base) && dcf.fcf_base > 0) {
    const updateDcf = () => {
      const g5Pct = Number($('[data-dcf-slider="g5"]', dcfWrap)?.value);
      const waccPct = Number($('[data-dcf-slider="wacc"]', dcfWrap)?.value);
      const gTermPct = Number($('[data-dcf-slider="gterm"]', dcfWrap)?.value);
      const g5Lbl = $('[data-dcf-label="g5"]', dcfWrap);
      const wLbl = $('[data-dcf-label="wacc"]', dcfWrap);
      const gtLbl = $('[data-dcf-label="gterm"]', dcfWrap);
      if (g5Lbl) g5Lbl.textContent = `${g5Pct.toFixed(1)}%`;
      if (wLbl) wLbl.textContent = `${waccPct.toFixed(2)}%`;
      if (gtLbl) gtLbl.textContent = `${gTermPct.toFixed(1)}%`;
      const fair = computeTwoStageDcfPrice({
        fcfBase: dcf.fcf_base,
        netDebt: dcf.net_debt,
        shares: dcf.shares,
        g5Pct,
        waccPct,
        gTermPct,
      });
      const fairEl = $('[data-dcf-fair]', dcfWrap);
      const upEl = $('[data-dcf-upside]', dcfWrap);
      if (fairEl) fairEl.textContent = fair ? fmtPrice(fair) : 'WACC 须高于 g∞';
      if (upEl) {
        if (fair && isNum(dcf.current_price) && dcf.current_price > 0) {
          const pctDiff = (fair / Number(dcf.current_price) - 1) * 100;
          upEl.className = tone(pctDiff);
          upEl.textContent = `较现价 ${fmtPct(pctDiff, 1)}`;
        } else {
          upEl.className = '';
          upEl.textContent = '调整参数重算';
        }
      }
    };
    $$('[data-dcf-slider]', dcfWrap).forEach((input) => input.addEventListener('input', updateDcf));
  }

  if (onJumpTab) {
    $$('[data-jump-tab]', host).forEach((el) => {
      el.addEventListener('click', () => onJumpTab(el.dataset.jumpTab));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onJumpTab(el.dataset.jumpTab); }
      });
    });
  }
}
