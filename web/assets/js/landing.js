import { api } from './api.js';
import { researchLines } from './charts.js';
import { instruments } from './views/research.js';
import { cssVar, fmtPct } from './utils.js';

const footer = document.getElementById('preview-data');
const chart = document.getElementById('preview-chart');
async function preview() {
  try {
    const { markets } = await api.get('/api/macro/brief', { timeout: 17000 });
    const size = markets.windows[60] ? 60 : 20;
    const snapshot = markets.windows[size];
    if (!snapshot) throw new Error('no shared observations');
    const lines = Object.keys(snapshot.risk).map((name) => {
      const prices = markets.values[name].slice(-size - 1);
      const color = cssVar('--' + instruments[name][2]);
      return { name, color, data: prices.map((v) => (v / prices[0] - 1) * 100) };
    });
    researchLines(chart, markets.dates.slice(-size - 1), lines);
    document.getElementById('interval').textContent = snapshot.start + ' — ' + snapshot.as_of;
    footer.innerHTML = lines.map((line) =>
      `<a href="/app#/brief?asset=${encodeURIComponent(line.name)}" style="color:${line.color}">${line.name}<b>${fmtPct(line.data.at(-1))}</b></a>`
    ).join('');
  } catch {
    chart.hidden = true;
    footer.textContent = '暂时无法对齐各类资产的最新观测。可进入晨报查看数据来源和更新状态。';
  }
}
preview();
