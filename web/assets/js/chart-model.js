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
