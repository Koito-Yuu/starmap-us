import { api } from './api.js';
import { create, clear, treemap } from './charts.js';
import { instruments } from './views/research.js';
import { $, $$, esc, fmtPct, fmtNum, isNum, tone, cssVar, hexToRgba } from './utils.js';

try {
  const settings = JSON.parse(localStorage.getItem('starmap.settings.v1'));
  if (settings?.scheme === 'cn') document.documentElement.dataset.scheme = 'cn';
} catch { /* The default scheme also works with storage disabled. */ }

const lookup = $('#lookup');
const input = lookup.elements.symbol;
lookup.onsubmit = (e) => {
  e.preventDefault();
  const code = input.value.trim().toUpperCase();
  if (/^[A-Z][A-Z0-9.-]{0,11}$/.test(code)) location.href = '/app#/chart/' + code;
  else {
    input.setCustomValidity('请输入有效的股票或 ETF 代码，例如 AAPL');
    input.reportValidity();
  }
};
input.oninput = () => input.setCustomValidity('');
document.addEventListener('keydown', (e) => {
  if ((e.key === '/' && e.target !== input) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
    e.preventDefault();
    input.focus();
    input.select();
  }
});

function draw(el, points) {
  const values = points.map((p) => p.v);
  const line = cssVar('--plot-blue');
  const grid = { show: true };
  const axis = { axisTick: { show: false }, axisLine: { show: false }, splitLine: grid };
  create(el, {
    animation: false,
    grid: { left: 1, top: 20, right: 54, bottom: 22 },
    tooltip: {
      trigger: 'axis', axisPointer: { type: 'line' },
      formatter: ([row]) => `<div class="plot-tip"><div>${esc(row.name)}<b>${fmtNum(row.value)}</b></div></div>`,
    },
    xAxis: { ...axis, type: 'category', data: points.map((p) => p.d), boundaryGap: false,
      axisLabel: { show: false, interval: Math.floor(points.length / 8) },
    },
    yAxis: { ...axis, type: 'value', scale: true, position: 'right', splitNumber: 5,
    },
    series: [{ type: 'line', data: values, showSymbol: false, itemStyle: { color: line },
      lineStyle: { color: line, width: 2 },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [
        { offset: 0, color: hexToRgba(line, .34) }, { offset: 1, color: hexToRgba(line, 0) },
      ] } },
      markPoint: { silent: true, symbol: 'circle', symbolSize: 9, label: { show: false },
        itemStyle: { color: line, borderColor: hexToRgba(line, .25), borderWidth: 6 },
        data: [{ coord: [values.length - 1, values.at(-1)] }] },
    }],
  });
}

async function preview() {
  const chart = $('#preview-chart');
  const strip = $('#preview-data');
  const price = $('#price');
  const windows = $$('[data-window]');
  let period = 120;
  try {
    const { markets } = await api.get('/api/macro/brief', { timeout: 20000 });
    const assets = markets.assets.filter(({ id }) => Object.hasOwn(instruments, id));
    let selected = assets.find((item) => item.points.length > 1);
    if (!selected) throw new Error();
    strip.innerHTML = assets.map((r) => `<button data-asset="${r.id}" title="${esc(r.as_of || '缺失')} · 较上一期">
      <span>${instruments[r.id][0]}<small>${r.id}${r.stale ? ' · 滞后' : ''}</small></span>
      <span><b>${fmtNum(r.value)}</b><em class="${tone(r.change)}">${fmtPct(r.change)}</em></span></button>`).join('');
    function render() {
      const { id, points, stale } = selected;
      const slice = points.slice(-period - 1);
      const canPlot = slice.length > 1;
      const change = canPlot && slice[0].v > 0 ? 100 * (slice.at(-1).v / slice[0].v - 1) : null;
      $('#asset').href = '/app#/brief?asset=' + encodeURIComponent(id) + '&period=' + period;
      $('#asset').textContent = instruments[id][3] + ' ↗';
      price.innerHTML = `${fmtNum(selected.value)} <span class="${tone(change)}">${canPlot ? fmtPct(change) + ' · ' + (slice.length - 1) + ' 期' : '观测不足'}</span>`;
      for (const b of windows) b.setAttribute('aria-pressed', String(Number(b.dataset.window) === period));
      for (const b of strip.children) b.setAttribute('aria-pressed', String(b.dataset.asset === id));
      $('#interval').innerHTML = canPlot ? `<span>${esc(slice[0].d)} — ${esc(slice.at(-1).d)}</span>${stale ? '滞后' : '日频'} · ${id}` : '';
      clear(chart);
      if (canPlot) draw(chart, slice);
    }
    strip.onclick = (e) => {
      const key = e.target.closest('button')?.dataset.asset;
      if (!key) return;
      selected = assets.find((item) => item.id === key);
      render();
    };
    for (const b of windows) b.onclick = () => { period = Number(b.dataset.window); render(); };
    render();
  } catch {
    chart.hidden = true;
    $('#periods').hidden = true;
    price.textContent = '暂时无法读取行情';
    $('#interval').textContent = '进入晨报查看数据来源和更新状态';
  }
}

async function marketMap() {
  const map = $('#map');
  try {
    const { heatmap } = await api.get('/api/market/overview', { timeout: 45000 });
    const rows = heatmap.filter((r) => isNum(r.market_cap) && isNum(r.change_pct))
      .sort((a, b) => b.market_cap - a.market_cap).slice(0, 50);
    map.textContent = '';
    if (!treemap(map, rows, { onSelect: (s) => { location.href = '/app#/chart/' + encodeURIComponent(s); } })) throw new Error();
  } catch { map.textContent = '暂无有效快照，稍后可前往市场总览查看。'; }
}
preview();
marketMap();
