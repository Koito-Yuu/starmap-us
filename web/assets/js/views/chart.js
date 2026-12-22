import { api } from '../api.js';
import { store } from '../store.js';
import { icon, starIcon, loadingInline, errorPanel, bindRetry, toast } from '../ui.js';
import { mark } from '../quotes.js';
import { $, $$, cssVar, esc, fmtCompact, fmtPrice, fmtPct, tone, hexToRgba, isNum } from '../utils.js';
import { create, exportPNG } from '../charts.js';
import { aggregate, alignDrawings, average, measure, rangeStart } from '../chart-model.js';

export const meta = { title: '专业图表' };
const units = { D: '日', W: '周', M: '月' };
const types = { candle: ['candles', 'K 线'], line: ['trendUp', '折线'], area: ['area', '面积'] };
const tools = { cursor: ['crosshair', '十字光标'], trend: ['draw', '趋势线'], level: ['level', '水平线'], measure: ['ruler', '测量涨跌幅'] };
const hint = { trend: '选择趋势线的起点和终点', level: '点选价位添加水平线', measure: '选择两个点测量涨跌幅' };
const windows = { 5: '--series-6', 20: '--accent', 60: '--gold', 200: '--violet' };
const spans = [[1, '1月'], [3, '3月'], [6, '6月'], [12, '1年'], [36, '3年'], [0, '全部']];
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
    ma: Array.isArray(value.ma) ? Object.keys(windows).filter((n) => value.ma.includes(n)) : ['20', '60'],
    volume: value.volume !== false, log: value.log === true,
    span: spans.some(([n]) => n === value.span) ? value.span : 6,
  };
}
function tool(attr, glyph, label, extra = '') {
  return `<button type="button" ${attr} class="room-tool" title="${label}" aria-label="${label}">${icon(glyph, 19)}${extra}</button>`;
}
function marks(lines, dates, color, last) {
  const additions = lines.flatMap(({ type, a, b }) => {
    if (type === 'level') return [{
      yAxis: a[1], lineStyle: { type: 'dashed', color: cssVar('--violet') },
      label: { formatter: fmtPrice(a[1]), backgroundColor: cssVar('--violet'), position: 'insideEndTop' },
    }];
    const result = measure(a, b, dates);
    const label = type === 'measure' ? `${fmtPct(result.change)} · ${result.count} 期` : '';
    return [[{
      coord: a, lineStyle: { type: 'solid', width: 2, color: cssVar('--accent') },
      label: { show: !!label, formatter: label, position: 'middle', backgroundColor: cssVar('--action') },
    }, { coord: b }]];
  });
  return {
    silent: true, symbol: 'none', animation: false,
    label: { color: '#fff', padding: [4, 5], fontFamily: 'Inter', fontSize: 11, fontWeight: 600, borderRadius: 3 },
    data: [...additions, {
      yAxis: last, lineStyle: { color, type: 'dotted', width: 1 },
      label: { formatter: fmtPrice(last), position: 'end', distance: 2, backgroundColor: color },
    }],
  };
}

function priceGuides(row, type, lines, dates) {
  const ink = type === 'candle' ? row.c >= row.o ? '--chart-up' : '--chart-down' : '--accent';
  return marks(lines, dates, cssVar(ink), row.c);
}

function options(bars, settings, averages, dates, lines, zoom, compact, viewport) {
  const up = cssVar('--chart-up'), down = cssVar('--chart-down');
  const accent = cssVar('--accent'), neutral = cssVar('--text-mute'), grid = cssVar('--chart-grid');
  const candle = settings.type === 'candle';
  const volume = settings.volume && bars.some((bar) => isNum(bar.v));
  const plots = volume ? [0, 1] : [0];
  const guides = priceGuides(bars[viewport.end], settings.type, lines, dates);
  const axis = { axisLine: { show: false }, axisTick: { show: false } };
  const cross = { color: cssVar('--chart-pointer'), type: 'dashed' };
  const labels = { color: neutral, fontSize: compact ? 10.5 : 12, hideOverlap: true, fontFamily: 'Inter' };
  const yPointer = { label: { formatter: ({ value }) => fmtPrice(value) } };
  // Leave clear space for the last-price badge when a tick falls behind it.
  let tolerance = 0;
  const yAxis = {
    ...axis, type: settings.log ? 'log' : 'value', logBase: 1.04, scale: true, position: 'right', splitNumber: 8,
    axisLabel: { ...labels, formatter: (v) => Math.abs(v - bars[viewport.end].c) < tolerance ? '' : fmtPrice(v) }, axisPointer: yPointer,
    splitLine: { lineStyle: { color: grid, width: 1 } },
    min: ({ min, max }) => Math.max(.00001, min - (max - min || min) * .055),
    max: ({ min, max }) => {
      tolerance = (max - min) * (compact ? .055 : .045);
      return max + (max - min || min) * .1;
    },
  };
  const primary = candle ? {
    type: 'candlestick', data: bars.map((r) => [r.o, r.c, r.l, r.h]),
    itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down },
    barMaxWidth: 24, barMinWidth: .8, large: false,
  } : {
    type: 'line', data: bars.map((r) => r.c), showSymbol: false, lineStyle: { color: accent, width: 2 },
    itemStyle: { color: accent }, areaStyle: settings.type === 'area' ? {
      color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: hexToRgba(accent, .32) }, { offset: 1, color: hexToRgba(accent, .015) },
      ]),
    } : undefined,
  };
  const frame = { left: compact ? 9 : 16, right: compact ? 65 : 83 };
  return {
    animation: false,
    tooltip: {
      trigger: 'axis', showContent: false, axisPointer: {
        type: 'cross', lineStyle: cross, crossStyle: cross,
        label: { backgroundColor: cssVar('--chart-axis-label-bg'), color: cssVar('--chart-axis-label-text'), fontSize: 11 },
      },
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [{ ...frame, top: 12, bottom: volume ? '24%' : 34 },
      ...(volume ? [{ ...frame, top: '78%', bottom: 33 }] : [])],
    xAxis: plots.map((i) => ({
      ...axis, type: 'category', data: dates, gridIndex: i, boundaryGap: true,
      axisLabel: { ...labels, show: i === plots.at(-1), margin: 12,
        formatter: (v) => settings.unit === 'M' ? v.slice(0, 7) : settings.span && settings.span < 12 ? v.slice(5) : v.slice(2) },
      axisPointer: { snap: true, label: { show: i === plots.at(-1) } },
      splitLine: { show: true, lineStyle: { color: grid } },
    })),
    yAxis: [yAxis, ...(volume ? [{
      ...axis, type: 'value', gridIndex: 1, position: 'right', splitNumber: 2,
      axisLabel: { ...labels, formatter: (v) => fmtCompact(v, 0) },
      axisPointer: { label: { formatter: ({ value }) => fmtCompact(value) } },
      splitLine: { lineStyle: { color: grid } },
    }] : [])],
    dataZoom: [{ type: 'inside', xAxisIndex: plots, filterMode: 'filter', minValueSpan: Math.min(5, bars.length - 1),
      zoomOnMouseWheel: true, moveOnMouseMove: true, preventDefaultMouseMove: false, ...zoom }],
    series: [{ ...primary, id: 'price', z: 3, markLine: guides, emphasis: { disabled: true } },
      ...Object.entries(averages).map(([n, data]) => ({
        type: 'line', name: 'MA' + n, data, symbol: 'none', smooth: false, z: 5,
        lineStyle: { color: cssVar(windows[n]), width: 1.45 },
        itemStyle: { color: cssVar(windows[n]) }, emphasis: { disabled: true },
      })),
      ...(volume ? [{
        name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1,
        data: bars.map((r) => ({ value: r.v ?? null, itemStyle: { color: hexToRgba(r.c >= r.o ? up : down, .54) } })),
        barWidth: '66%', emphasis: { disabled: true },
      }] : []),
    ],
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
      ${Object.keys(windows).map((key) => `<label><input type="checkbox" data-ma="${key}"><i style="background:var(${windows[key]})"></i>移动平均线 MA ${key}</label>`).join('')}
      <label><input type="checkbox" data-volume>成交量</label>
      <a href="#/stock/${symbol}?section=price">更多技术指标 ${icon('arrowUpRight', 15)}</a>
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
  let chart, bars, dates, averages, drawings;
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
    legend.innerHTML = `<time>${esc(row.t)}</time>${[['开',row.o],['高',row.h],['低',row.l],['收',row.c]].map(([key,num]) =>
      `<span>${key} <b class="${direction}">${fmtPrice(num)}</b></span>`).join('')}<b class="${tone(pct)}">${fmtPct(pct)}</b>`;
    find('.room-ma').innerHTML = Object.entries(averages).map(([n,v]) =>
      `<span>MA ${n} <b style="color:var(${windows[n]})">${fmtPrice(v[index])}</b></span>`).join('') +
      (pref.volume ? `<span>成交量 <b class="${direction}">${fmtCompact(row.v)}</b></span>` : '');
  };
  const render = (reset = false) => {
    const scale = !reset && chart && !chart.isDisposed() ? chart.getOption().dataZoom[0] : null;
    bars = aggregate(daily, pref.unit);
    dates = bars.map((bar) => bar.t);
    const stored = read(storageKey(), []);
    drawings = Array.isArray(stored) ? stored.filter((d) => Array.isArray(d?.a) && Number.isFinite(d.a[1]) &&
      (d.type === 'level' || (['trend', 'measure'].includes(d.type) && Array.isArray(d.b) && Number.isFinite(d.b[1])))).slice(-40) : [];
    averages = Object.fromEntries(pref.ma.map((n) => [n, average(bars, Number(n))]));
    const zoom = scale ? { startValue: scale.startValue, endValue: scale.endValue }
      : { startValue: rangeStart(bars, pref.span), endValue: bars.length - 1 };
    chooseTool('cursor');
    buttonState('data-unit', pref.unit);
    buttonState('data-kind', pref.type);
    buttonState('data-span', reset ? pref.span : find('[data-span][aria-pressed=true]')?.dataset.span);
    find('[data-log]').setAttribute('aria-pressed', String(pref.log));
    for (const b of $$('[data-ma]', root)) b.checked = pref.ma.includes(b.dataset.ma);
    find('[data-volume]').checked = pref.volume;
    find('[data-undo]').disabled = find('[data-erase]').disabled = !drawings.length;
    const basis = ({ adjusted: '复权', forward_adjusted: '前复权', raw: '未复权' })[payload.price_basis] || '';
    find('.room-name').innerHTML = `<b>${esc(symbol)}</b> · ${units[pref.unit]}线 · USD <small class="${payload.degraded ? 'warning-ink' : ''}">${payload.degraded ? '缓存 · ' : ''}${basis}</small>`;
    find('[data-feed]').textContent = [payload.source, basis, '截至 ' + dates.at(-1)].filter(Boolean).join(' · ');
    const lines = alignDrawings(drawings, dates, pref.unit);
    const viewport = { end: zoom.endValue };
    activeBar = null;
    readout(viewport.end);
    chart = create(plot, options(bars, pref, averages, dates, lines, zoom, small.matches, viewport));
    chart.on('updateAxisPointer', (ev) => {
      const x = ev.axesInfo?.find((a) => a.axisDim === 'x');
      if (x) readout(x.value);
    });
    // Panning back in history must not put a future close on the visible price axis.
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
      studies.style.left = Math.max(6, Math.min(left, root.clientWidth - 224)) + 'px';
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
    pref.volume = find('[data-volume]').checked;
    save(preferenceKey, pref);
    render();
  };
  root.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const { unit, kind, span, draw } = button.dataset;
    if (button.closest('.compact-actions')) showStudies(false);
    if (draw) return chooseTool(draw);
    if (button.hasAttribute('data-studies')) return showStudies(studies.hidden);
    if (button.hasAttribute('data-chart-save')) {
      const { startValue, endValue } = chart.getOption().dataZoom[0];
      const start = dates[startValue] || dates[0], end = dates[endValue] || dates.at(-1);
      const ma = pref.ma.length ? 'MA ' + pref.ma.join('/') : '';
      const flags = [ma, pref.log ? '对数' : ''].filter(Boolean).join(' · ');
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
