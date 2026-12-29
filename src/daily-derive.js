/* Worker JSON + the local calendar -> view model for the daily dashboard.
 *
 * Two kinds of data meet here and they fail differently:
 *
 *   - The calendar half (date, week, year, month grid, federal holidays) is
 *     computed, not fetched. It cannot be stale and cannot be missing.
 *   - The weather half is the same ROBN4 payload the marine dashboard uses,
 *     so every accessor is defensive in the same way: missing values become
 *     EM ("—") rather than throwing.
 *
 * Everything is computed in TZ, never in the runner's clock. GitHub's runners
 * are UTC, so between 00:00 and 05:00 UTC a naive `new Date().getDay()` is a
 * day ahead of the Kindle holding the thing.
 */
import { TZ, parseLocal, tzParts, weekOfYear, weeksOfYear } from './derive.js';

const EM = '—';
const n0 = (v) => (v == null || !isFinite(v)) ? EM : String(Math.round(v));
const n2 = (v) => (v == null || !isFinite(v)) ? EM : v.toFixed(2);
const ok = (sec) => sec && sec.available !== false;

const WEEKDAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MONTHS = ['January','February','March','April','May','June',
                'July','August','September','October','November','December'];

/* ---------- calendar primitives ----------
 * All of these take and return plain UTC Dates used purely as calendar
 * arithmetic: the y/m/d came out of tzParts, so there is no zone left in them.
 */
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const dayOf = (dt) => dt.getUTCDay();                  // 0 = Sunday
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInYear = (y) => isLeap(y) ? 366 : 365;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/* Week counting lives in derive.js so both dashboards share one basis;
 * see the long note there for why it is not ISO-8601. */

/** nth weekday of a month; n < 0 means the last one. */
function nthWeekday(y, m, wd, n) {
  if (n > 0) {
    const shift = (wd - dayOf(utc(y, m, 1)) + 7) % 7;
    return utc(y, m, 1 + shift + (n - 1) * 7);
  }
  const last = daysInMonth(y, m);
  const shift = (dayOf(utc(y, m, last)) - wd + 7) % 7;
  return utc(y, m, last - shift);
}

/* ---------- US federal holidays ----------
 * 5 U.S.C. 6103. A holiday falling on Saturday is observed the Friday before
 * and one falling on Sunday the Monday after, which is the date that actually
 * closes the post office — so that is the date this counts down to.
 */
function federalHolidays(y) {
  const raw = [
    ["New Year's Day",            utc(y, 1, 1)],
    ['Martin Luther King Jr. Day', nthWeekday(y, 1, 1, 3)],
    ["Washington's Birthday",      nthWeekday(y, 2, 1, 3)],
    ['Memorial Day',               nthWeekday(y, 5, 1, -1)],
    ['Juneteenth',                utc(y, 6, 19)],
    ['Independence Day',          utc(y, 7, 4)],
    ['Labor Day',                  nthWeekday(y, 9, 1, 1)],
    ['Columbus Day',               nthWeekday(y, 10, 1, 2)],
    ['Veterans Day',              utc(y, 11, 11)],
    ['Thanksgiving Day',           nthWeekday(y, 11, 4, 4)],
    ['Christmas Day',             utc(y, 12, 25)],
  ];
  return raw.map(([name, date]) => {
    const wd = dayOf(date);
    const observed = wd === 6 ? new Date(date.getTime() - 864e5)
                   : wd === 0 ? new Date(date.getTime() + 864e5)
                   : date;
    return { name, date, observed, shifted: observed.getTime() !== date.getTime() };
  });
}

/** The next federal holiday at or after `today`, looking into next year. */
function nextHoliday(today) {
  const y = today.getUTCFullYear();
  const all = [...federalHolidays(y), ...federalHolidays(y + 1)]
    .filter(h => h.observed >= today)
    .sort((a, b) => a.observed - b.observed);
  const h = all[0];
  if (!h) return null;
  const days = Math.round((h.observed - today) / 864e5);
  return {
    name: h.name,
    date: `${WEEKDAYS[dayOf(h.observed)]}, ${MONTHS[h.observed.getUTCMonth()]} ${h.observed.getUTCDate()}`,
    days,
    // "0 days away" reads as a bug; say what it means instead.
    away: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days} days away`,
    // Named only when the observed date differs, so the countdown is explicable.
    shifted: h.shifted
      ? `${MONTHS[h.date.getUTCMonth()].slice(0,3)} ${h.date.getUTCDate()} observed`
      : null,
  };
}

/** Month grid, Monday-first, zero-padded to whole weeks. */
function monthGrid(y, m) {
  const first = (dayOf(utc(y, m, 1)) + 6) % 7;         // Mon = 0
  const n = daysInMonth(y, m);
  const cells = Array(first).fill(0).concat(
    Array.from({ length: n }, (_, i) => i + 1));
  while (cells.length % 7) cells.push(0);
  const rows = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}

/* ---------- the weather half ---------- */

/* The worker says "rising_rapidly". Printed as-is it overflows its cell and
   gets ellipsised to "rising_r...", which is worse than useless -- it hides
   the half of the word that carries the meaning. */
const TREND = {
  steady: 'steady', rising: 'rising', falling: 'falling',
  rising_rapidly: 'rising fast', falling_rapidly: 'falling fast',
};
const trendWord = (t) => !t ? EM : (TREND[t] || String(t).replace(/_/g, ' '));

/** Six 4-hour blocks covering the next day, from the worker's hourly series. */
function forecastBlocks(hourly) {
  if (!ok(hourly) || !Array.isArray(hourly.periods)) return [];
  const out = [];
  for (let i = 1; i < hourly.periods.length && out.length < 6; i += 4) {
    const p = hourly.periods[i];
    if (!p) break;
    out.push({
      t: (p.time_local || '').split(', ')[1]?.replace(':00', '') ?? EM,
      temp: n0(p.temp_f),
      cond: p.short_forecast || EM,
    });
  }
  return out;
}

/* ---------- entry point ---------- */

export function deriveDaily(d, now = new Date(), config = {}) {
  const p = tzParts(now, TZ);
  const today = utc(p.y, p.mo, p.d);

  const doy = Math.round((today - utc(p.y, 1, 1)) / 864e5) + 1;
  const diy = daysInYear(p.y);
  const week = weekOfYear(doy);
  const wiy = weeksOfYear(diy);
  const dowIndex = (dayOf(today) + 6) % 7;             // Mon = 0

  const air = d?.air, pr = d?.pressure, aq = d?.aqi, sun = d?.sun, moon = d?.moon;
  const fs = d?.feed_status;
  const firstHour = (ok(d?.hourly) && d.hourly.periods?.[0]) || null;

  const hhmm = (s) => {
    const dt = parseLocal(s, now, TZ);
    if (!dt) return EM;
    const q = tzParts(dt, TZ);
    const h12 = q.h % 12 === 0 ? 12 : q.h % 12;
    return `${h12}:${String(q.mi).padStart(2, '0')} ${q.h < 12 ? 'AM' : 'PM'}`;
  };

  // Daylight from the two timestamps rather than a worker field, so it stays
  // right if either one is missing (then it is simply EM).
  const srD = parseLocal(sun?.sunrise_local, now, TZ);
  const ssD = parseLocal(sun?.sunset_local, now, TZ);
  let daylight = EM;
  if (srD && ssD && ssD > srD) {
    const mins = Math.round((ssD - srD) / 60000);
    daylight = `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
  }

  const quotes = config.quotes || [];
  // Deterministic, not random: the same day renders the same quote every 15
  // minutes, so a refresh never looks like the dashboard changed its mind.
  const quote = quotes.length ? quotes[(doy - 1) % quotes.length] : null;

  return {
    meta: {
      weekday: WEEKDAYS[dayOf(today)],
      dateFull: `${MONTHS[p.mo - 1]} ${p.d}, ${p.y}`,
      month: MONTHS[p.mo - 1].toUpperCase(),
      year: p.y,
      todayDate: p.d,
      doy, daysInYear: diy, daysLeftYear: diy - doy,
      pctYear: Math.round(doy / diy * 100),
      isoWeek: week, weeksInYear: wiy, weeksLeft: Math.max(wiy - week, 0),
      dowIndex, daysLeftWeek: 6 - dowIndex,
    },
    cal: monthGrid(p.y, p.mo),
    holiday: nextHoliday(today),
    wx: {
      temp: n0(air?.temperature_f),
      cond: firstHour?.short_forecast || EM,
      high: n0(air?.high_f), low: n0(air?.low_f),
      // Observed so far today, never a forecast, so the template always says "so
      // far". partial_day used to decide that, but it was false at 17:32 with the
      // day still running, and the label then read like a forecast high.
      rh: air?.humidity_pct == null ? EM : `${Math.round(air.humidity_pct)}%`,
      dew: n0(air?.dew_point_f),
      pressure: n2(pr?.inHg), ptrend: trendWord(pr?.trend),
      aqi: ok(aq) ? n0(aq.current) : EM,
      aqiBand: ok(aq) ? (aq.band || EM) : 'unavailable',
      available: air?.temperature_f != null || !!firstHour,
      // The device badge measures time since OUR render, and since a render
      // that reproduces the same pixels now resets it, nothing else on this
      // page would notice an upstream that had frozen. The marine dashboard
      // has always carried the feed chip; this one needs it for the same
      // reason. Shown only when the worker says the feed is not fresh, so a
      // healthy page stays clean.
      feed: fs && fs.level && fs.level !== 'fresh'
        ? (fs.age_minutes == null
            ? `feed ${fs.level}`
            : `feed ${Math.round(fs.age_minutes)}m old`)
        : null,
    },
    fc: forecastBlocks(d?.hourly),
    sun: { rise: hhmm(sun?.sunrise_local), set: hhmm(sun?.sunset_local), daylight },
    moon: {
      label: moon?.label || EM,
      illum: moon?.illumination_pct == null ? null : Math.round(moon.illumination_pct),
      // phase is cycle position (0 = new, .5 = full), not illumination: it only
      // picks which limb is lit. The disc itself comes from illumination_pct.
      waxing: moon?.phase != null ? moon.phase < 0.5 : true,
      nextFull: moon?.next_full_local ? moon.next_full_local.split(',')[0] : EM,
      nextNew: moon?.next_new_local ? moon.next_new_local.split(',')[0] : EM,
    },
    habits: config.habits || [],
    quote,
  };
}
