import { api } from '../api.js';
import * as charts from '../charts.js';
import { emptyState, icon, loadingInline } from '../ui.js';
import { $, $$, esc, fmtNum, fmtPct, isNum, downloadCSV, tone } from '../utils.js';
import { viewHead, briefLink } from './common.js';
import { bindSheet, chartOrEmpty, segments, pressed, sourceButton, title, value } from './research.js';

export const capital = { meta: { title: 'AI 资本开支' }, mount: mountCapital };
export const liquidity = { meta: { title: '流动性传导' }, mount: mountLiquidity };

const amount = (n, signed = false) => isNum(n) ? value(n / 1e8, '', signed, 1) : '—';

function bars(rows, digits, unit) {
  const max = Math.max(...rows.map(([, n]) => Math.abs(n || 0)), .00001);
  return `<div class="attribution">${rows.map(([label, n, meta = '']) =>
    `<div><span>${esc(label)}${meta ? `<small class="attr-meta">${esc(meta)}</small>` : ''}</span><i><i class="${tone(n)}" style="width:${Math.abs(n || 0) * 50 / max}%;${n < 0 ? 'right' : 'left'}:50%"></i></i>
       <b>${value(n, unit, true, digits)}</b></div>`).join('')}</div>`;
}

function capitalTable(items) {
  return `<section class="panel">${title('grid', '七家公司对照', '<small>最近财年 · 亿美元</small>')}
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>公司</th><th>财年末</th><th>资本开支</th><th>同比</th><th>占经营现金流</th><th>自由现金流</th>
        <th>回购与股息</th><th>占自由现金流</th><th>长期债务</th></tr></thead>
      <tbody>${items.map((r) => `<tr data-fiscal-row="${r.symbol}"><td><a href="#/stock/${r.symbol}">${r.symbol}</a></td>
        ${r.available ? `<td>${esc(r.date)}</td><td>${amount(r.capex)}</td><td>${fmtPct(r.capex_yoy, 1)}</td>
          <td class="${r.capex_to_ocf > 100 ? 'warning-ink' : ''}">${fmtPct(r.capex_to_ocf, 1, false)}</td>
          <td>${amount(r.fcf)}</td><td>${amount(r.returned)}</td><td>${fmtPct(r.payout, 1, false)}</td>
          <td>${amount(r.long_term_debt)}</td>` : '<td class="muted" colspan="8">无法读取完整年报</td>'}</tr>`).join('')}</tbody>
    </table></div>
    <p class="reading">SEC Companyfacts · 资本开支覆盖全部业务，无法单独归因于 AI。财年末不同的公司不合计。回购或股息缺失时保留空值，现金流非正时不计算对应比率。</p></section>`;
}

function capitalDetail(root, item) {
  const host = $('[data-company]', root);
  charts.clear($('.chart', host));
  $$('[data-fiscal-row]', root).forEach((tr) => tr.classList.toggle('selected', tr.dataset.fiscalRow === item.symbol));
  const extra = item.cash_after_returns;
  const explanation = !isNum(extra) ? '回购或股息披露不完整，无法计算剩余现金。'
    : extra < 0 ? '当年经营现金流未覆盖资本开支及股东回报。需结合现金余额、债务变动和融资披露核实缺口来源。'
    : '当年经营现金流覆盖了资本开支、回购和股息。剩余金额尚未扣除并购等其他现金用途。';
  host.innerHTML = `<section class="panel">${title('bars', item.symbol + ' · 现金流与资本开支', '<small>按财年 · 亿美元</small>')}
      <div class="chart fiscal-chart"></div></section>
    <section class="panel cash-panel">${title('wallet', '股东回报覆盖', `<small>${esc(item.date)}</small>`)}
      <div class="cash-lines">${[['经营现金流',item.ocf],['减　资本开支',item.capex],['自由现金流',item.fcf],
        ['减　股份回购',item.buybacks],['减　现金股息',item.dividends],['回报后余量',extra]].map(([label,n]) =>
        `<div><span>${label}</span><b>${amount(n)}</b></div>`).join('')}</div>
      <p class="reading">${explanation}</p>
      <a class="topic-link" href="#/stock/${item.symbol}?section=financials">查看 ${item.symbol} 财报 ${icon('arrowUpRight', 14)}</a>
    </section>`;
  charts.fiscalChart($('.chart', host), item.history);
}

async function mountCapital(root, params, ctx) {
  const head = (actions) => viewHead({ title: 'AI 资本开支', eyebrow: 'CAPITAL EXPENDITURE',
    sub: '七大科技公司能否用经营现金流同时覆盖扩张、回购和股息？', actions });
  root.innerHTML = head(briefLink) + loadingInline('正在读取七家公司年报…');
  const { items } = await api.get('/api/macro/capital', { signal: ctx.signal, timeout: 40000 });
  if (!ctx.isActive()) return;
  const available = items.filter((r) => r.available);
  const item = available.find((r) => r.symbol === params.symbol) || available[0];
  if (!item) {
    root.innerHTML = head(briefLink) + emptyState('暂无可用年报', 'SEC 数据暂不可用，稍后重试。', '<button class="btn" data-retry>重试</button>');
    $('[data-retry]', root).onclick = ctx.reload;
    return;
  }
  root.innerHTML = `<section class="view topics">${head(briefLink + `<button type="button" data-csv class="btn primary">${icon('download')}导出数据</button>`)}
    <div class="company-tabs">${segments('选择公司', 'company-key', available.map((r) => [r.symbol, r.symbol]), item.symbol)}
      <span>${available.length} / ${items.length} 家年报可用</span></div>
    <div class="desk-grid" data-company></div>${capitalTable(items)}
    <details class="topic-note"><summary>如何检验扩张对资产负债表的影响</summary>
      <p>先核对公司自身历年资本开支占经营现金流的变化，再看股东回报后是否仍有余量。股东回报包括股份回购与现金股息。相邻财年末间隔 330 至 400 天才计算资本开支同比。</p>
      <p>长期债务列示财年末余额。新增融资、到期偿还和重分类均可能改变余额。要判断融资是否用于数据中心建设，需核对现金流量表和年报附注。</p></details></section>`;
  capitalDetail(root, item);
  $$('[data-company-key]', root).forEach((button) => {
    button.onclick = () => {
      pressed(button);
      const key = button.dataset.companyKey;
      history.replaceState(null, '', '#/capital?symbol=' + key);
      capitalDetail(root, available.find((r) => r.symbol === key));
    };
  });
  $('[data-csv]', root).onclick = () => downloadCSV('starmap-capital.csv', [
    ['公司', '财年末', '经营现金流 USD', '资本开支 USD', '同比 %', '占经营现金流 %', '自由现金流 USD', '回购 USD', '现金股息 USD', '回报后余量 USD', '长期债务 USD'],
    ...items.map((r) => [r.symbol, r.date, r.ocf, r.capex, r.capex_yoy, r.capex_to_ocf, r.fcf, r.buybacks, r.dividends, r.cash_after_returns, r.long_term_debt]),
  ]);
}

function creditTable(credit) {
  return `<section class="panel credit-panel">${title('layers', '信用分层', '<small>ICE BofA · OAS · bp</small>')}
    <div class="table-wrap"><table class="data-table"><thead><tr><th>评级</th><th>最新</th><th>5 期变化</th><th>窗口分位</th><th>近 60 期</th><th>观测日</th></tr></thead>
      <tbody>${credit.map((c) => `<tr><td>${esc(c.name)}</td><td>${value(c.value, '', false, 0)}</td>
        <td>${value(c.change, '', true, 0)}</td><td>${isNum(c.percentile) ? `P${fmtNum(c.percentile, 0)}` : '—'}</td><td><div class="credit-spark"></div></td>
        <td>${esc(c.as_of || '—')}${c.stale ? ' · 旧' : ''}</td></tr>`).join('')}</tbody>
    </table></div><p class="reading">各评级独立取样，末行只用共同日期。BB、B 和 CCC 及以下是高收益债的子集。</p></section>`;
}

function dollarPanel(el, data, windowSize) {
  const model = data.windows[windowSize];
  if (!model) {
    el.innerHTML = emptyState('暂停分解', data.stale ? '含滞后观测，等待更新。' : '共同观测不足或因子缺少独立变化。');
    return;
  }
  const c = model.contributions;
  const tStats = model.t_stats || {};
  const tTag = (key) => (isNum(tStats[key]) ? `t=${fmtNum(tStats[key], 2)}` : '');
  const stud = isNum(model.studentized_residual) ? value(model.studentized_residual, '×', true) : value(model.residual_scale, '×', true);
  el.innerHTML = `<div class="model-sum model-sum--4">
    <span>实际变动<b>${fmtPct(model.actual, 3)}</b></span>
    <span>调整 R² / R²<b>${isNum(model.adj_r2) ? fmtNum(model.adj_r2, 2) : '—'} / ${fmtNum(model.r2, 2)}</b></span>
    <span>学生化残差<b>${stud}</b></span>
    <span>回归标准误 σ<b>${isNum(model.sigma) ? fmtNum(model.sigma, 3) + '%' : '—'}</b></span>
  </div>
    ${bars([
      ['10Y 实际利率', c.DFII10, tTag('DFII10')],
      ['VIX', c.VIX, tTag('VIX')],
      ['铜期货基金', c.CPER, tTag('CPER')],
      ['截距', c.constant, tTag('constant')],
      ['残差', model.residual, isNum(model.leverage) ? `h=${fmtNum(model.leverage, 2)}` : ''],
    ], 3, ' pp')}
    <p class="reading">${esc(data.as_of)} · 广义美元指数。用 ${esc(model.start)} 至 ${esc(model.train_end)} 的 ${windowSize} 个共同变化 OLS 拟合；学生化残差已按杠杆值 √(1+h) 校正，t 统计量反映各因子在训练期内的显著性。</p>`;
}

async function mountLiquidity(root, params, ctx) {
  const head = (actions) => viewHead({ title: '流动性传导', eyebrow: 'LIQUIDITY & CREDIT',
    sub: '从美联储资产负债表、短端融资到信用分层，核对美元的同步变化。', actions });
  root.innerHTML = head(briefLink) + loadingInline('正在对齐资金利率、信用和汇率日期…');
  const data = await api.get('/api/macro/brief', { signal: ctx.signal, timeout: 20000 });
  if (!ctx.isActive()) return;
  const { liquidity: net, funding, repo, real_rates: rates, dollar, credit } = data;
  const components = { WALCL: '总资产', WDTGAL: '财政部账户', RRPONTSYD: '隔夜逆回购' };
  root.innerHTML = `<section class="view topics">${head(briefLink + sourceButton(data))}
    ${data.missing.length ? `<p class="desk-warn">缺失数据 · ${esc(data.missing.join('、'))}</p>` : ''}
    ${data.stale.length ? `<p class="desk-warn">滞后数据 · ${esc(data.stale.join('、'))}</p>` : ''}
    <div class="desk-grid">
      <section class="panel">${title('activity', '净流动性', `<small>${esc(net.as_of || '—')} · 十亿美元</small>`)}
        <div class="topic-num">${value(net.value, ' B', false, 1)} <small>近 4 期 ${value(net.change, ' B', true, 1)}${isNum(net.change_13w) ? ` · 近 13 期 ${value(net.change_13w, ' B', true, 1)}` : ''}</small></div>
        <div class="chart topic-chart" data-net></div></section>
      <section class="panel">${title('bars', '变化来源', segments('桥接周期', 'bridge-win', [[4, '4 周'], [13, '13 周']], 4))}
        <div data-bridge-body></div>
        <a href="#/macro?section=policy" class="topic-link">核对准备金与政策走廊 ${icon('arrowUpRight', 14)}</a></section>
      <section class="panel">${title('bank', '隔夜融资', `<small>${esc(funding.as_of || '—')} · SOFR − IORB</small>`)}
        <div class="topic-num">${value(funding.value, ' bp', true, 1)}
          <small>${funding.sample ? `近 ${funding.sample} 期有 ${funding.above} 期为正` : '缺少共同观测'}${isNum(funding.percentile) ? ` · 窗口分位 P${fmtNum(funding.percentile, 0)}` : ''}</small></div>
        <div class="chart topic-chart" data-funding></div>
        <p class="reading">纽约联储隔夜正回购 ${value(repo?.v, ' B', false, 3)} · ${esc(repo?.d || '待发布')}。5Y 实际收益率 ${value(rates.DFII5?.v, '%')}，10Y 实际收益率 ${value(rates.DFII10?.v, '%')}，10s5s 实际斜率 ${value(rates.slope_10s5s?.v, ' pp', true)}。</p></section>
      <section class="panel">${title('currency', '美元变动分解', segments('训练窗口', 'training', [[60,'60 期'],[120,'120 期']], 60))}
        <div data-dollar></div></section>
      ${creditTable(credit)}
      <section class="panel">${title('globe', '日元与波动')}
        <div class="chart topic-chart" data-carry></div>
        <p class="reading">曲线为美元兑日元（USD/JPY）近 5 期变动率（%），按与 VIX 共同交易日对齐。日元显著升值（曲线下行）伴随波动率抬升时，可进一步核对利差与融资压力。</p>
        <a href="#/brief?asset=USD%2FJPY" class="topic-link">查看日元与波动条件 ${icon('arrowUpRight', 14)}</a></section>
    </div>
    <details class="topic-note"><summary>数据口径与模型边界</summary>
      <p>净流动性取共同周三的 (WALCL − WDTGAL) / 1000 − RRPONTSYD，单位为十亿美元。缺周不补值。SOFR 与 IORB 的百分数之差乘以 100 得到基点。纽约联储按操作编号去重，合计同日公布的全额分配隔夜正回购接受金额。</p>
      <p>广义美元 DTWEXBGS 收益率对 10 年期实际利率变化（bp）、VIX 和 CPER 收益率做带截距最小二乘拟合。各项贡献为系数乘当期因子，残差按训练期回归标准误缩放。各市场观测时间有差异，该分解只描述同时变动，无法识别因果或外汇干预。</p></details>
  </section>`;
  bindSheet(root, data);
  chartOrEmpty($('[data-net]', root), net.points, { name: '净流动性', unit: ' B', digits: 1 });
  chartOrEmpty($('[data-funding]', root), funding.points, { name: 'SOFR − IORB', unit: ' bp', references: [{ value: 0, label: '零' }] });
  chartOrEmpty($('[data-carry]', root), data.radar.find((r) => r.left === 'USD/JPY').history, { name: 'USD/JPY', unit: '%' });
  $$('.credit-spark', root).forEach((el, i) => {
    const points = credit[i].points;
    if (points.length > 1) charts.sparkline(el, points.map((p) => p.v), points.at(-1).v <= points[0].v);
    else el.textContent = '—';
  });
  dollarPanel($('[data-dollar]', root), dollar, 60);
  $$('[data-training]', root).forEach((b) => {
    b.onclick = () => { pressed(b); dollarPanel($('[data-dollar]', root), dollar, b.dataset.training); };
  });
  const renderBridge = (weeks) => {
    const host = $('[data-bridge-body]', root);
    if (!host) return;
    const rows = Number(weeks) === 13 ? (net.bridge_13w || []) : (net.bridge || []);
    const change = Number(weeks) === 13 ? net.change_13w : net.change;
    host.innerHTML = rows.length
      ? `${bars(rows.map((r) => [components[r.id], r.contribution]), 2, ' B')}
         <p class="reading">近 ${weeks} 个共同周三（截至 ${esc(net.as_of)}），净变化合计 ${value(change, ' B', true, 1)}。总资产增加为正贡献，财政部账户与隔夜逆回购增加为负贡献。</p>`
      : emptyState('缺少连续样本', `至少需要 ${Number(weeks) + 1} 个共同周三。`);
  };
  renderBridge(4);
  $$('[data-bridge-win]', root).forEach((b) => {
    b.onclick = () => { pressed(b); renderBridge(b.dataset.bridgeWin); };
  });
}
