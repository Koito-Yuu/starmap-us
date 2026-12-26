import { api } from '../api.js';
import { store } from '../store.js';
import { icon, starIcon, loadingInline, errorPanel, bindRetry, toast } from '../ui.js';
import { mark } from '../quotes.js';
import { $, $$, cssVar, esc, fmtCompact, fmtNum, fmtPrice, fmtPct, tone, hexToRgba, isNum } from '../utils.js';
import { create, exportPNG } from '../charts.js';
import { aggregate, alignDrawings, average, bollinger, ema, macdSeries, measure, rangeStart, rsiSeries } from '../chart-model.js';

export const meta = { title: '专业图表' };
const units = { D: '日', W: '周', M: '月' };
const types = { candle: ['candles', 'K 线'], line: ['trendUp', '折线'], area: ['area', '面积'] };
const tools = {
  cursor: ['crosshair', '十字光标'],
  trend: ['draw', '趋势线'],
  level: ['level', '水平线'],
  fib: ['layers', '黄金分割'],
  measure: ['ruler', '测量涨跌幅'],
};
const hint = {
  trend: '选择趋势线的起点和终点',
  level: '点选价位添加水平线',
  fib: '选择波段的起点和终点绘制黄金分割回撤',
  measure: '选择两个点测量涨跌幅',
};
const windows = { 5: '--plot-teal', 20: '--plot-gold', 60: '--plot-pink', 200: '--plot-purple' };
const spans = [[1, '1月'], [3, '3月'], [6, '6月'], [12, '1年'], [36, '3年'], [0, '全部']];
const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const preferenceKey = 'starmap.chart-room.v1';

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
function save(key, data) {
  try { localStorage.setItem(key, JSON.stringify(data)); } catch { toast('浏览器未保存图表设置', 'warn'); }
}
function settings() {
  const value = read(preferenceKey, {});
  return {
    unit: Object.hasOwn(units, value.unit) ? value.unit : 'D',
    type: Object.hasOwn(types, value.type) ? value.type : 'candle',
    maType: value.maType === 'ema' ? 'ema' : 'sma',
    ma: Array.isArray(value.ma) ? Object.keys(windows).filter((n) => value.ma.includes(n)) : ['20', '60'],
    bb: value.bb === true,
    volume: value.volume !== false,
    rsi: value.rsi === true,
    macd: value.macd === true,
    log: value.log === true,
    span: spans.some(([n]) => n === value.span) ? value.span : 6,
  };
}
function tool(attr, glyph, label, extra = '') {
  return `<button type="button" ${attr} class="room-tool" title="${label}" aria-label="${label}">${icon(glyph, 19)}${extra}</button>`;
}
function marks(lines, dates, color, last) {
  const gold = cssVar('--plot-gold');
  const violet = cssVar('--violet');
  const accent = cssVar('--accent');
  const mute = cssVar('--text-mute');
  const additions = lines.flatMap(({ type, a, b }) => {
    if (type === 'level') return [{
      yAxis: a[1], lineStyle: { type: 'dashed', width: 1.25, color: violet },
      label: { formatter: fmtPrice(a[1]), backgroundColor: violet, position: 'insideEndTop' },
    }];
    if (type === 'fib') {
      const span = a[1] - b[1];
      if (!Number.isFinite(span) || Math.abs(span) < 1e-9) return [];
      const [x1, x2] = dates.indexOf(a[0]) <= dates.indexOf(b[0]) ? [a[0], b[0]] : [b[0], a[0]];
      return FIB_RATIOS.map((ratio) => {
        const y = b[1] + span * ratio;
        const keyLevel = ratio === 0.382 || ratio === 0.5 || ratio === 0.618;
        const tint = keyLevel ? gold : ratio === 0 || ratio === 1 ? mute : accent;
        return [{
          coord: [x1, y],
          lineStyle: { type: keyLevel ? 'dashed' : 'dotted', width: keyLevel ? 1.2 : 1, color: hexToRgba(tint, keyLevel ? 0.88 : 0.65) },
          label: {
            show: true,
            formatter: `${(ratio * 100).toFixed(ratio === 0 || ratio === 0.5 || ratio === 1 ? 0 : 1)}% · ${fmtPrice(y)}`,
            position: 'end',
            distance: 4,
            backgroundColor: hexToRgba(tint, keyLevel ? 0.92 : 0.78),
            padding: [2, 5],
            fontSize: 10.5,
          },
        }, { coord: [x2, y] }];
      });
    }
    const result = measure(a, b, dates);
    const label = type === 'measure' ? `${fmtPct(result.change)} · ${result.count} 期` : '';
    return [[{
      coord: a, lineStyle: { type: 'solid', width: 1.85, color: accent },
      label: { show: !!label, formatter: label, position: 'middle', backgroundColor: cssVar('--action') },
    }, { coord: b }]];
  });
  return {
    silent: true, symbol: 'none', animation: false,
    label: { color: '#fff', padding: [3, 6], fontFamily: 'Inter', fontSize: 11, fontWeight: 600, borderRadius: 4 },
    data: [...additions, {
      yAxis: last, lineStyle: { color, type: 'dotted', width: 1.1 },
      label: { formatter: fmtPrice(last), position: 'end', distance: 2, backgroundColor: color },
    }],
  };
}

function priceGuides(row, type, lines, dates) {
  const ink = type === 'candle' ? (row.c >= row.o ? '--chart-up' : '--chart-down') : '--plot-blue';
  return marks(lines, dates, cssVar(ink), row.c);
}

function subPaneLayout(kinds, frame) {
  const count = kinds.length;
  if (count === 0) return { grids: [{ ...frame, top: 12, bottom: 34 }], labels: [] };
  if (count === 1) {
    return {
      grids: [{ ...frame, top: 12, bottom: '24%' }, { ...frame, top: '78.5%', bottom: 33 }],
      labels: [{ kind: kinds[0], top: '76%' }],
    };
  }
  if (count === 2) {
    return {
      grids: [
        { ...frame, top: 12, bottom: '41%' },
        { ...frame, top: '61.5%', height: '14.5%' },
        { ...frame, top: '79.5%', bottom: 33 },
      ],
      labels: [{ kind: kinds[0], top: '59%' }, { kind: kinds[1], top: '77%' }],
    };
  }
  return {
    grids: [
      { ...frame, top: 12, bottom: '53%' },
      { ...frame, top: '49.5%', height: '11.5%' },
      { ...frame, top: '64.5%', height: '12.5%' },
      { ...frame, top: '80.5%', bottom: 33 },
    ],
    labels: [
      { kind: kinds[0], top: '47.2%' },
      { kind: kinds[1], top: '62.2%' },
      { kind: kinds[2], top: '78.2%' },
    ],
  };
}

function options(bars, pref, studiesData, dates, lines, zoom, compact, viewport) {
  const up = cssVar('--chart-up'), down = cssVar('--chart-down');
  const accent = cssVar('--plot-blue'), gold = cssVar('--plot-gold'), violet = cssVar('--plot-purple');
  const neutral = cssVar('--text-mute'), gridColor = cssVar('--chart-grid');
  const candle = pref.type === 'candle';
  const hasVol = pref.volume && bars.some((bar) => isNum(bar.v));
  const subKinds = [...(hasVol ? ['volume'] : []), ...(pref.rsi ? ['rsi'] : []), ...(pref.macd ? ['macd'] : [])];
  const plots = Array.from({ length: 1 + subKinds.length }, (_, i) => i);
  const guides = priceGuides(bars[viewport.end], pref.type, lines, dates);
  const axis = { axisLine: { show: false }, axisTick: { show: false } };
  const cross = { color: cssVar('--chart-pointer'), type: 'dashed', width: 1 };
  const labels = { color: neutral, hideOverlap: true, fontSize: compact ? 10.5 : 11 };
  const splitLine = { lineStyle: { color: gridColor, width: 1, type: [2, 3] } };
  const yPointer = { label: { formatter: ({ value }) => fmtPrice(value) } };
  let tolerance = 0;
  const priceYAxis = {
    ...axis, type: pref.log ? 'log' : 'value', logBase: 1.04, scale: true, position: 'right', splitNumber: 7,
    axisLabel: { ...labels, formatter: (v) => Math.abs(v - bars[viewport.end].c) < tolerance ? '' : fmtPrice(v) },
    axisPointer: yPointer,
    splitLine,
    min: ({ min, max }) => Math.max(0.00001, min - (max - min || min) * 0.055),
    max: ({ min, max }) => {
      tolerance = (max - min) * (compact ? 0.055 : 0.045);
      return max + (max - min || min) * 0.1;
    },
  };
  const primary = candle ? {
    type: 'candlestick', data: bars.map((r) => [r.o, r.c, r.l, r.h]),
    itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down },
    barMaxWidth: 24, barMinWidth: 0.8, large: false,
  } : {
    type: 'line', data: bars.map((r) => r.c), showSymbol: false, lineStyle: { color: accent, width: 2 },
    itemStyle: { color: accent },
    areaStyle: pref.type === 'area' ? {
      color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: hexToRgba(accent, 0.2) },
        { offset: 0.55, color: hexToRgba(accent, 0.07) },
        { offset: 1, color: hexToRgba(accent, 0.01) },
      ]),
    } : undefined,
  };
  const frame = { left: compact ? 9 : 16, right: compact ? 65 : 83 };
  const layout = subPaneLayout(subKinds, frame);
  const subLabelMap = { volume: '成交量', rsi: 'RSI (14)', macd: 'MACD (12, 26, 9)' };
  const graphic = layout.labels.map((item) => ({
    type: 'text',
    left: frame.left + 4,
    top: item.top,
    silent: true,
    style: {
      text: subLabelMap[item.kind],
      fill: neutral,
      font: '500 11px Inter, "Noto Sans SC", sans-serif',
    },
  }));

  const maPrefix = pref.maType === 'ema' ? 'EMA' : 'MA';
  const series = [
    { ...primary, id: 'price', z: 3, markLine: guides, emphasis: { disabled: true } },
    ...Object.entries(studiesData.averages).map(([n, data]) => ({
      type: 'line', name: `${maPrefix}${n}`, data, symbol: 'none', smooth: false, z: 5,
      lineStyle: { color: cssVar(windows[n]), width: 1.4 },
      itemStyle: { color: cssVar(windows[n]) }, emphasis: { disabled: true },
    })),
  ];
  if (pref.bb && studiesData.bb) {
    const safePrice = (arr) => (pref.log ? arr.map((v) => (isNum(v) && v > 0 ? v : null)) : arr);
    series.push(
      {
        type: 'line', name: 'BB Upper', data: safePrice(studiesData.bb.upper), symbol: 'none', z: 4,
        lineStyle: { color: hexToRgba(accent, 0.72), width: 1.15, type: 'dashed' }, emphasis: { disabled: true },
      },
      {
        type: 'line', name: 'BB Mid', data: safePrice(studiesData.bb.mid), symbol: 'none', z: 4,
        lineStyle: { color: hexToRgba(accent, 0.48), width: 1, type: 'dotted' }, emphasis: { disabled: true },
      },
      {
        type: 'line', name: 'BB Lower', data: safePrice(studiesData.bb.lower), symbol: 'none', z: 4,
        lineStyle: { color: hexToRgba(accent, 0.72), width: 1.15, type: 'dashed' }, emphasis: { disabled: true },
      },
    );
  }

  const yAxes = [priceYAxis];
  subKinds.forEach((kind, idx) => {
    const gridIndex = idx + 1;
    if (kind === 'volume') {
      yAxes.push({
        ...axis, type: 'value', gridIndex, position: 'right', splitNumber: 2,
        axisLabel: { ...labels, formatter: (v) => fmtCompact(v, 0) },
        axisPointer: { label: { formatter: ({ value }) => fmtCompact(value) } },
        splitLine,
      });
      series.push({
        name: '成交量', type: 'bar', xAxisIndex: gridIndex, yAxisIndex: gridIndex,
        data: bars.map((r) => ({ value: r.v ?? null, itemStyle: { color: hexToRgba(r.c >= r.o ? up : down, 0.5), borderRadius: [2, 2, 0, 0] } })),
        barWidth: '64%', emphasis: { disabled: true },
      });
    } else if (kind === 'rsi') {
      yAxes.push({
        ...axis, type: 'value', gridIndex, position: 'right', min: 0, max: 100, interval: 50,
        axisLabel: { ...labels, formatter: (v) => `${v}` },
        axisPointer: { label: { formatter: ({ value }) => fmtNum(value, 1) } },
        splitLine: { show: false },
      });
      series.push({
        name: 'RSI(14)', type: 'line', xAxisIndex: gridIndex, yAxisIndex: gridIndex,
        data: studiesData.rsi, symbol: 'none',
        lineStyle: { color: violet, width: 1.5 }, itemStyle: { color: violet },
        markArea: { silent: true, itemStyle: { color: hexToRgba(violet, 0.055) }, data: [[{ yAxis: 30 }, { yAxis: 70 }]] },
        markLine: {
          silent: true, symbol: 'none', animation: false, label: { show: false },
          lineStyle: { color: hexToRgba(neutral, 0.45), type: 'dashed', width: 1 },
          data: [{ yAxis: 30 }, { yAxis: 70 }],
        },
        emphasis: { disabled: true },
      });
    } else if (kind === 'macd') {
      yAxes.push({
        ...axis, type: 'value', gridIndex, position: 'right', splitNumber: 2,
        axisLabel: { ...labels, formatter: (v) => fmtNum(v, 2) },
        axisPointer: { label: { formatter: ({ value }) => fmtNum(value, 2) } },
        splitLine,
      });
      const hist = studiesData.macd.hist;
      series.push(
        {
          name: 'MACD 柱', type: 'bar', xAxisIndex: gridIndex, yAxisIndex: gridIndex,
          data: hist.map((v, i) => {
            if (!isNum(v)) return null;
            const prev = hist[i - 1];
            const stronger = !isNum(prev) || Math.abs(v) >= Math.abs(prev);
            return {
              value: v,
              itemStyle: { color: hexToRgba(v >= 0 ? up : down, stronger ? 0.78 : 0.34), borderRadius: v >= 0 ? [2, 2, 0, 0] : [0, 0, 2, 2] },
            };
          }),
          barWidth: '60%', emphasis: { disabled: true },
        },
        {
          name: 'DIF', type: 'line', xAxisIndex: gridIndex, yAxisIndex: gridIndex,
          data: studiesData.macd.dif, symbol: 'none', lineStyle: { color: accent, width: 1.4 }, emphasis: { disabled: true },
        },
        {
          name: 'DEA', type: 'line', xAxisIndex: gridIndex, yAxisIndex: gridIndex,
          data: studiesData.macd.dea, symbol: 'none', lineStyle: { color: gold, width: 1.3 }, emphasis: { disabled: true },
        },
      );
    }
  });

  return {
    animation: false,
    graphic,
    tooltip: {
      trigger: 'axis', showContent: false, axisPointer: {
        type: 'cross', lineStyle: cross, crossStyle: cross,
        label: { backgroundColor: cssVar('--chart-axis-label-bg'), color: cssVar('--chart-axis-label-text'), fontSize: 11 },
      },
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: layout.grids,
    xAxis: plots.map((i) => ({
      ...axis, type: 'category', data: dates, gridIndex: i, boundaryGap: true,
      axisLabel: {
        ...labels, show: i === plots.at(-1), margin: 12,
        formatter: (v) => pref.unit === 'M' ? v.slice(0, 7) : pref.span && pref.span < 12 ? v.slice(5) : v.slice(2),
      },
      axisPointer: { snap: true, label: { show: i === plots.at(-1) } },
      splitLine: { show: true, lineStyle: { color: gridColor, type: [2, 3] } },
    })),
    yAxis: yAxes,
    dataZoom: [{
      type: 'inside', xAxisIndex: plots, filterMode: 'filter', minValueSpan: Math.min(5, bars.length - 1),
      zoomOnMouseWheel: true, moveOnMouseMove: true, preventDefaultMouseMove: false, ...zoom,
    }],
    series,
  };
}

export async function mount(root, { symbol }, ctx) {
  const pref = settings();
  const watched = () => store.isWatched(symbol);
  root.innerHTML = `<section class="chart-room">
    <header class="room-top">
      <button class="room-symbol" type="button" data-pick-symbol title="切换标的">${mark(symbol)}${esc(symbol)}${icon('search', 15)}</button>
      <button class="room-tool" data-star-symbol type="button" aria-label="切换自选">${starIcon(watched(), 18)}</button>
      <div class="room-group" aria-label="周期">${Object.keys(units).map((key) => `<button type="button" data-unit="${key}">${units[key]}</button>`).join('')}</div>
      <div class="room-group" aria-label="图形">${Object.entries(types).map(([key, [glyph, label]]) => tool(`data-kind="${key}"`, glyph, label)).join('')}</div>
      ${tool('data-studies aria-expanded="false"', 'sliders', '指标', '<span>指标</span>')}
      <a class="room-profile" href="${store.symbolPath(symbol)}">研究档案 ${icon('arrowUpRight', 15)}</a>
      ${tool('data-chart-save', 'camera', '导出图表 PNG')}
      ${tool('data-focus-mode', 'expand', '专注模式 · Shift F')}
    </header>
    <div class="studies-menu" hidden>
      <div class="studies-head">
        <span>均线口径</span>
        <div class="studies-seg" role="group" aria-label="均线口径">
          <button type="button" data-ma-type="sma">SMA</button>
          <button type="button" data-ma-type="ema">EMA</button>
        </div>
      </div>
      ${Object.keys(windows).map((key) => `<label><input type="checkbox" data-ma="${key}"><i style="background:var(${windows[key]})"></i><span data-ma-label="${key}">MA ${key}</span></label>`).join('')}
      <div class="studies-sep"></div>
      <label><input type="checkbox" data-bb><i style="background:var(--plot-blue)"></i>布林通道 BB (20, 2σ)</label>
      <label><input type="checkbox" data-volume><i style="background:var(--text-mute)"></i>成交量</label>
      <label><input type="checkbox" data-rsi><i style="background:var(--plot-purple)"></i>RSI (14)</label>
      <label><input type="checkbox" data-macd><i style="background:var(--plot-gold)"></i>MACD (12, 26, 9)</label>
      <a href="#/stock/${symbol}?section=price">完整技术工作室 ${icon('arrowUpRight', 15)}</a>
      <div class="compact-actions">
        <a href="${store.symbolPath(symbol)}">研究档案 ${icon('arrowUpRight', 15)}</a>
        ${tool('data-chart-save', 'camera', '导出图表 PNG', '导出图表')}
        ${tool('data-focus-mode', 'expand', '专注模式', '专注模式')}
      </div>
    </div>
    <div class="room-layout">
      <div class="draw-tools" role="group" aria-label="绘图工具">
        ${Object.entries(tools).map(([key, [glyph, label]]) => tool(`data-draw="${key}"`, glyph, label)).join('')}
        <hr>${tool('data-undo', 'undo', '撤销上一个标记')}${tool('data-erase', 'trash', '清空本周期标记')}
      </div>
      <div class="room-main">
        <div class="room-legend"><div class="room-name"></div><div class="room-ohlc"></div><div class="room-ma"></div></div>
        <div class="plot-wrap"><div class="room-plot">${loadingInline('正在读取日线…')}</div><div class="draw-layer" hidden></div>
          <div class="draw-hint" role="status" hidden></div>
        </div>
        <div class="room-footer">
          <div class="spans">${spans.map(([n, label]) => `<button data-span="${n}">${label}</button>`).join('')}</div>
          <small data-feed></small>
          <button data-log>对数</button>${tool('data-reset-scale', 'refresh', '重置缩放')}
        </div>
      </div>
    </div>
  </section>`;

  const find = (q) => $(q, root);
  const plot = find('.room-plot');
  const legend = find('.room-ohlc');
  const layer = find('.draw-layer');
  const message = find('.draw-hint');
  const studies = find('.studies-menu');
  const star = find('[data-star-symbol]');
  const syncStar = () => {
    star.innerHTML = starIcon(watched(), 18);
    star.classList.toggle('watched', watched());
    star.title = watched() ? '移出自选' : '加入自选';
    star.setAttribute('aria-pressed', String(watched()));
  };
  syncStar();
  find('[data-pick-symbol]').onclick = () => {
    if (document.documentElement.classList.contains('focus-mode')) $('.leave-focus').click();
    document.getElementById('global-search').focus();
  };
  star.onclick = () => {
    if (!watched() && store.watchlist().length >= 15) return toast('自选最多 15 只', 'warn');
    store.toggleWatch(symbol);
    syncStar();
  };
  window.addEventListener('starmap:store', syncStar, { signal: ctx.signal });

  let payload;
  try {
    payload = await api.get(`/api/stocks/${symbol}/chart?range=5Y`, { signal: ctx.signal, timeout: 20000 });
    if (!payload?.bars?.length) throw new Error('暂无可用日线');
  } catch (error) {
    if (!ctx.isActive()) return;
    plot.innerHTML = errorPanel(error.message || '图表暂不可用');
    bindRetry(plot, ctx.reload);
    return;
  }
  if (!ctx.isActive()) return;
  const daily = payload.bars.filter((b) => [b.o, b.h, b.l, b.c].every((n) => isNum(n) && n > 0));
  if (daily.length < 2) {
    plot.innerHTML = errorPanel('该标的缺少足够的价格记录。');
    bindRetry(plot, ctx.reload);
    return;
  }
  plot.innerHTML = '';

  let chart, bars, dates, studiesData, drawings;
  let mode = 'cursor', origin = null;
  const storageKey = () => `starmap.annotations.v1.${symbol}.${pref.unit}`;
  const small = matchMedia('(max-width: 640px)');
  const buttonState = (attr, value) => {
    $$('[' + attr + ']', root).forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute(attr) === String(value))));
  };
  function chooseTool(type) {
    mode = type;
    origin = null;
    buttonState('data-draw', type);
    layer.hidden = message.hidden = mode === 'cursor';
    message.textContent = hint[type] || '';
  }

  let activeBar;
  const readout = (index) => {
    const row = bars[index];
    if (!row || index === activeBar) return;
    activeBar = index;
    const prev = bars[index - 1]?.c;
    const pct = prev ? (row.c / prev - 1) * 100 : null;
    const direction = tone(row.c - row.o);
    legend.innerHTML = `<time>${esc(row.t)}</time>${[['开', row.o], ['高', row.h], ['低', row.l], ['收', row.c]].map(([key, num]) =>
      `<span>${key} <b class="${direction}">${fmtPrice(num)}</b></span>`).join('')}<b class="${tone(pct)}">${fmtPct(pct)}</b>`;
    const maPrefix = pref.maType === 'ema' ? 'EMA' : 'MA';
    const bits = Object.entries(studiesData.averages).map(([n, v]) =>
      `<span>${maPrefix} ${n} <b style="color:var(${windows[n]})">${fmtPrice(v[index])}</b></span>`);
    if (pref.bb && studiesData.bb && isNum(studiesData.bb.mid[index])) {
      bits.push(`<span>BB <b style="color:var(--plot-blue)">${fmtPrice(studiesData.bb.upper[index])} / ${fmtPrice(studiesData.bb.lower[index])}</b></span>`);
    }
    if (pref.volume) bits.push(`<span>成交量 <b class="${direction}">${fmtCompact(row.v)}</b></span>`);
    if (pref.rsi && isNum(studiesData.rsi[index])) {
      bits.push(`<span>RSI(14) <b style="color:var(--plot-purple)">${fmtNum(studiesData.rsi[index], 1)}</b></span>`);
    }
    if (pref.macd && isNum(studiesData.macd.dif[index])) {
      bits.push(`<span>MACD <b style="color:var(--plot-blue)">${fmtNum(studiesData.macd.dif[index], 2)}</b> / <b style="color:var(--plot-gold)">${fmtNum(studiesData.macd.dea[index], 2)}</b></span>`);
    }
    find('.room-ma').innerHTML = bits.join('');
  };

  const render = (reset = false) => {
    const scale = !reset && chart && !chart.isDisposed() ? chart.getOption().dataZoom[0] : null;
    bars = aggregate(daily, pref.unit);
    dates = bars.map((bar) => bar.t);
    const stored = read(storageKey(), []);
    drawings = Array.isArray(stored) ? stored.filter((d) => Array.isArray(d?.a) && Number.isFinite(d.a[1]) &&
      (d.type === 'level' || (['trend', 'measure', 'fib'].includes(d.type) && Array.isArray(d.b) && Number.isFinite(d.b[1])))).slice(-40) : [];
    const maFn = pref.maType === 'ema' ? ema : average;
    studiesData = {
      averages: Object.fromEntries(pref.ma.map((n) => [n, maFn(bars, Number(n))])),
      bb: pref.bb ? bollinger(bars, 20, 2) : null,
      rsi: pref.rsi ? rsiSeries(bars, 14) : [],
      macd: pref.macd ? macdSeries(bars, 12, 26, 9) : { dif: [], dea: [], hist: [] },
    };
    const zoom = scale ? { startValue: scale.startValue, endValue: scale.endValue }
      : { startValue: rangeStart(bars, pref.span), endValue: bars.length - 1 };
    chooseTool('cursor');
    buttonState('data-unit', pref.unit);
    buttonState('data-kind', pref.type);
    buttonState('data-ma-type', pref.maType);
    buttonState('data-span', reset ? pref.span : find('[data-span][aria-pressed=true]')?.dataset.span);
    find('[data-log]').setAttribute('aria-pressed', String(pref.log));
    const maPrefix = pref.maType === 'ema' ? 'EMA' : 'MA';
    for (const b of $$('[data-ma]', root)) b.checked = pref.ma.includes(b.dataset.ma);
    for (const s of $$('[data-ma-label]', root)) s.textContent = `${maPrefix} ${s.dataset.maLabel}`;
    find('[data-bb]').checked = pref.bb;
    find('[data-volume]').checked = pref.volume;
    find('[data-rsi]').checked = pref.rsi;
    find('[data-macd]').checked = pref.macd;
    find('[data-undo]').disabled = find('[data-erase]').disabled = !drawings.length;
    const basis = ({ adjusted: '复权', forward_adjusted: '前复权', raw: '未复权' })[payload.price_basis] || '';
    find('.room-name').innerHTML = `<b>${esc(symbol)}</b> · ${units[pref.unit]}线 · USD <small class="${payload.degraded ? 'warning-ink' : ''}">${payload.degraded ? '缓存 · ' : ''}${basis}</small>`;
    find('[data-feed]').textContent = [payload.source, basis, '截至 ' + dates.at(-1)].filter(Boolean).join(' · ');
    const lines = alignDrawings(drawings, dates, pref.unit);
    const viewport = { end: zoom.endValue };
    activeBar = null;
    readout(viewport.end);
    chart = create(plot, options(bars, pref, studiesData, dates, lines, zoom, small.matches, viewport));
    chart.on('updateAxisPointer', (ev) => {
      const x = ev.axesInfo?.find((a) => a.axisDim === 'x');
      if (x) readout(x.value);
    });
    const instance = chart;
    let pending = false;
    chart.on('datazoom', () => {
      buttonState('data-span', null);
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        if (instance.isDisposed()) return;
        const end = instance.getOption().dataZoom[0].endValue;
        if (!bars[end] || end === viewport.end) return;
        viewport.end = end;
        instance.setOption({ series: [{ id: 'price', markLine: priceGuides(bars[end], pref.type, lines, dates) }] });
        readout(end);
      });
    });
    chart.getZr().on('globalout', () => readout(viewport.end));
  };
  render(true);
  small.addEventListener('change', () => render(), { signal: ctx.signal });

  function commitDrawing() {
    save(storageKey(), drawings.slice(-40));
    render();
  }
  layer.addEventListener('click', (event) => {
    const box = plot.getBoundingClientRect();
    const pixel = [event.clientX - box.left, event.clientY - box.top];
    if (!chart.containPixel({ gridIndex: 0 }, pixel)) return;
    const [i, price] = chart.convertFromPixel({ gridIndex: 0 }, pixel);
    if (!dates[i] || !Number.isFinite(price)) return;
    const point = [dates[i], price];
    if (mode === 'level') drawings.push({ type: mode, a: point });
    else if (!origin) {
      origin = point;
      message.textContent = `起点 ${origin[0]} · ${fmtPrice(price)}　选择终点`;
      return;
    } else drawings.push({ type: mode, a: origin, b: point });
    commitDrawing();
  });
  const showStudies = (visible) => {
    studies.hidden = !visible;
    find('[data-studies]').setAttribute('aria-expanded', String(visible));
    if (visible) {
      const left = find('[data-studies]').getBoundingClientRect().left - root.getBoundingClientRect().left;
      studies.style.left = Math.max(6, Math.min(left, root.clientWidth - 246)) + 'px';
    }
  };
  document.addEventListener('pointerdown', (e) => {
    if (!studies.hidden && !e.target.closest('[data-studies], .studies-menu')) showStudies(false);
  }, { signal: ctx.signal });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      showStudies(false);
      chooseTool('cursor');
    }
  }, { signal: ctx.signal });
  studies.onchange = () => {
    pref.ma = $$('[data-ma]:checked', root).map((b) => b.dataset.ma);
    pref.bb = find('[data-bb]').checked;
    pref.volume = find('[data-volume]').checked;
    pref.rsi = find('[data-rsi]').checked;
    pref.macd = find('[data-macd]').checked;
    save(preferenceKey, pref);
    render();
  };
  root.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const { unit, kind, span, draw, maType } = button.dataset;
    if (button.closest('.compact-actions')) showStudies(false);
    if (draw) return chooseTool(draw);
    if (maType) {
      if (pref.maType === maType) return;
      pref.maType = maType;
      save(preferenceKey, pref);
      return render();
    }
    if (button.hasAttribute('data-studies')) return showStudies(studies.hidden);
    if (button.hasAttribute('data-chart-save')) {
      const { startValue, endValue } = chart.getOption().dataZoom[0];
      const start = dates[startValue] || dates[0], end = dates[endValue] || dates.at(-1);
      const maPrefix = pref.maType === 'ema' ? 'EMA' : 'MA';
      const ma = pref.ma.length ? `${maPrefix} ${pref.ma.join('/')}` : '';
      const flags = [ma, pref.bb ? 'BB' : '', pref.rsi ? 'RSI' : '', pref.macd ? 'MACD' : '', pref.log ? '对数' : ''].filter(Boolean).join(' · ');
      return exportPNG(plot, `Starmap-${symbol}-${pref.unit}-${end}.png`, {
        title: `${symbol} · ${units[pref.unit]}线 · USD` + (flags ? ' · ' + flags : ''),
        detail: [start + ' — ' + end, payload.source, find('.room-name small').textContent].filter(Boolean).join(' · '),
      });
    }
    if (button.hasAttribute('data-undo')) { drawings.pop(); return commitDrawing(); }
    if (button.hasAttribute('data-erase')) {
      if (window.confirm('清空该标的当前周期的全部标记？')) { drawings = []; commitDrawing(); }
      return;
    }
    if (unit) pref.unit = unit;
    else if (kind) pref.type = kind;
    else if (span !== undefined) pref.span = Number(span);
    else if (button.hasAttribute('data-log')) pref.log = !pref.log;
    else if (!button.hasAttribute('data-reset-scale')) return;
    save(preferenceKey, pref);
    render(!!unit || span !== undefined || button.hasAttribute('data-reset-scale'));
  });
}
