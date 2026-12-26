// Trading sessions are already dated in the exchange's time zone.
function periodKey(day, unit) {
  if (unit === 'D') return day;
  if (unit === 'M') return day.slice(0, 7);
  const utc = new Date(day + 'T00:00:00Z');
  const weekday = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - weekday);
  return utc.toISOString().slice(0, 10);
}

export function aggregate(daily, unit) {
  if (unit === 'D') return daily;
  const bars = [];
  let prevKey;
  for (const row of daily) {
    const key = periodKey(row.t, unit);
    if (key !== prevKey) {
      bars.push({ ...row });
      prevKey = key;
    } else {
      const prev = bars.at(-1);
      prev.t = row.t;
      prev.c = row.c;
      prev.h = Math.max(prev.h, row.h);
      prev.l = Math.min(prev.l, row.l);
      prev.v = row.v == null || prev.v == null ? null : Number(prev.v) + Number(row.v);
    }
  }
  return bars;
}

export function average(bars, n) {
  let sum = 0;
  return bars.map(({ c }, i) => {
    sum += Number(c);
    if (i >= n) sum -= bars[i - n].c;
    return i < n - 1 ? null : sum / n;
  });
}

export function ema(bars, n) {
  if (!bars.length || n < 1) return [];
  const k = 2 / (n + 1);
  const out = new Array(bars.length).fill(null);
  let sum = 0;
  let prev = null;
  for (let i = 0; i < bars.length; i += 1) {
    const val = Number(bars[i].c);
    if (!Number.isFinite(val)) { prev = null; sum = 0; continue; }
    if (prev === null) {
      sum += val;
      if (i >= n - 1) {
        prev = sum / n;
        out[i] = prev;
      }
    } else {
      prev = prev + k * (val - prev);
      out[i] = prev;
    }
  }
  return out;
}

export function bollinger(bars, n = 20, mult = 2) {
  const mid = average(bars, n);
  const upper = new Array(bars.length).fill(null);
  const lower = new Array(bars.length).fill(null);
  for (let i = n - 1; i < bars.length; i += 1) {
    const m = mid[i];
    if (m === null) continue;
    let sq = 0;
    for (let j = i - n + 1; j <= i; j += 1) {
      const diff = Number(bars[j].c) - m;
      sq += diff * diff;
    }
    const sd = Math.sqrt(sq / n);
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { mid, upper, lower };
}

export function rsiSeries(bars, n = 14) {
  const out = new Array(bars.length).fill(null);
  if (bars.length <= n) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < bars.length; i += 1) {
    const diff = Number(bars[i].c) - Number(bars[i - 1].c);
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i <= n) {
      avgGain += gain;
      avgLoss += loss;
      if (i === n) {
        avgGain /= n;
        avgLoss /= n;
        out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
      }
    } else {
      avgGain = (avgGain * (n - 1) + gain) / n;
      avgLoss = (avgLoss * (n - 1) + loss) / n;
      out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }
  return out;
}

export function macdSeries(bars, fast = 12, slow = 26, signal = 9) {
  const fastEma = ema(bars, fast);
  const slowEma = ema(bars, slow);
  const dif = bars.map((_, i) => (fastEma[i] !== null && slowEma[i] !== null ? fastEma[i] - slowEma[i] : null));
  const dea = new Array(bars.length).fill(null);
  const hist = new Array(bars.length).fill(null);
  const k = 2 / (signal + 1);
  let seed = 0;
  let count = 0;
  let prev = null;
  for (let i = 0; i < dif.length; i += 1) {
    const v = dif[i];
    if (v === null) continue;
    if (prev === null) {
      seed += v;
      count += 1;
      if (count === signal) {
        prev = seed / signal;
        dea[i] = prev;
        hist[i] = 2 * (v - prev);
      }
    } else {
      prev = prev + k * (v - prev);
      dea[i] = prev;
      hist[i] = 2 * (v - prev);
    }
  }
  return { dif, dea, hist };
}

export function rangeStart(bars, months) {
  if (!months || !bars.length) return 0;
  const end = new Date(bars.at(-1).t + 'T00:00:00Z');
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() - months + 1);
  end.setUTCDate(0);
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  const cutoff = end.toISOString().slice(0, 10);
  return Math.max(0, bars.findIndex((bar) => bar.t >= cutoff));
}

export function measure(a, b, dates) {
  const count = Math.abs(dates.indexOf(b[0]) - dates.indexOf(a[0]));
  return { count, change: a[1] ? 100 * (b[1] / a[1] - 1) : null };
}

// The last session of an unfinished week/month moves as new bars arrive.
// Store the original click and resolve it to the current bar only at render time.
export function alignDrawings(lines, dates, unit) {
  if (!lines.length) return [];
  const calendar = new Map(dates.map((d) => [periodKey(d, unit), d]));
  const project = (point) => {
    const [date, value] = point;
    if (typeof date !== 'string' || !Number.isFinite(Date.parse(date + 'T00:00:00Z'))) return null;
    const bar = calendar.get(periodKey(date, unit));
    return bar ? [bar, value] : null;
  };
  return lines.flatMap((line) => {
    if (line.type === 'level') return [line];
    const a = project(line.a);
    const b = project(line.b);
    return a && b ? [{ ...line, a, b }] : [];
  });
}
