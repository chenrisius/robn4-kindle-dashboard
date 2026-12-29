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
import { TZ, moonAhead, parseLocal, shortBand, tzParts, weekOfYear, weeksOfYear } from './derive.js';

const EM = '—';
const n0 = (v) => (v == null || !isFinite(v)) ? EM : String(Math.round(v));
const n2 = (v) => (v == null || !isFinite(v)) ? EM : v.toFixed(2);
const kn = (v) => v.toFixed(v >= 99.95 ? 0 : 1);          // no decimal from 100 kt, as on Marine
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

/* ---------- solstices and equinoxes ----------
 * Meeus, Astronomical Algorithms (2nd ed.), ch. 27: a mean time for each event
 * plus 24 periodic terms. Computed rather than tabled so it never runs out.
 * The moment matters, not just the day: the 2027 winter solstice is 02:42 UTC
 * on 22 December, which is still the 21st in New York.
 */
const SEASONS = [
  ['Spring equinox',  2451623.80984, 365242.37404,  0.05169, -0.00411, -0.00057],
  ['Summer solstice', 2451716.56767, 365241.62603,  0.00325,  0.00888, -0.00030],
  ['Fall equinox',    2451810.21715, 365242.01767, -0.11575,  0.00337,  0.00078],
  ['Winter solstice', 2451900.05952, 365242.74049, -0.06223, -0.00823,  0.00032],
];
const SEASON_TERMS = [
  [485, 324.96, 1934.136], [203, 337.23, 32964.467], [199, 342.08, 20.186],
  [182, 27.85, 445267.112], [156, 73.14, 45036.886], [136, 171.52, 22518.443],
  [77, 222.54, 65928.934], [74, 296.72, 3034.906], [70, 243.58, 9037.513],
  [58, 119.81, 33718.147], [52, 297.17, 150.678], [50, 21.02, 2281.226],
  [45, 247.54, 29929.562], [44, 325.15, 31555.956], [29, 60.93, 4443.417],
  [18, 155.12, 67555.328], [17, 288.79, 4562.452], [16, 198.04, 62894.029],
  [14, 199.76, 31436.921], [12, 95.39, 14577.848], [12, 287.11, 31931.756],
  [12, 320.81, 34777.259], [9, 227.73, 1222.114], [8, 15.45, 16859.074],
];
const DELTA_T = 72;   // seconds that astronomical time runs ahead of UTC, near enough for decades

/** The four events of a year, as moments. */
export function seasonsOf(year) {
  const cos = (deg) => Math.cos(deg * Math.PI / 180);
  const Y = (year - 2000) / 1000;
  return SEASONS.map(([name, a, b, c, d, e]) => {
    const mean = a + Y * (b + Y * (c + Y * (d + Y * e)));
    const T = (mean - 2451545) / 36525, w = 35999.373 * T - 2.47;
    const sum = SEASON_TERMS.reduce((t, [A, B, C]) => t + A * cos(B + C * T), 0);
    const jd = mean + 0.00001 * sum / (1 + 0.0334 * cos(w) + 0.0007 * cos(2 * w));
    return { name, at: new Date((jd - 2440587.5) * 864e5 - DELTA_T * 1000) };
  });
}

/* Short enough for the dates list, which has about 195px for a name. */
const SHORT = {
  'Martin Luther King Jr. Day': 'MLK Jr. Day',
  "Washington's Birthday": 'Presidents\u2019 Day',
  'Thanksgiving Day': 'Thanksgiving',
  'Independence Day': 'July 4th',
};
/* Shorter still where "(obs.)" has to fit after the name. */
const SHORT_OBS = {
  "New Year's Day": 'New Year\u2019s',
  'Veterans Day': 'Veterans',
  'Christmas Day': 'Christmas',
};

/** The days federal offices close in one month, as day numbers. */
const holidaysIn = (y, m) => [...federalHolidays(y), ...federalHolidays(y + 1)]
  .map(h => h.observed)
  .filter(o => o.getUTCFullYear() === y && o.getUTCMonth() === m - 1)
  .map(o => o.getUTCDate());

/** The next `count` dates worth knowing: holidays, clock changes, the moon, and
 *  whichever solstice or equinox comes next (never more than one).
 *  Only the moon needs the feed, so without it the list is still full. */
function datesAhead(today, moons, count = 8) {
  const y = today.getUTCFullYear();
  const all = [y, y + 1].flatMap(yr => [
    ...federalHolidays(yr).map(h => ({
      at: h.observed,
      // The countdown is to the day off, so say when that is not the day itself.
      name: h.shifted ? `${SHORT_OBS[h.name] || SHORT[h.name] || h.name} (obs.)` : SHORT[h.name] || h.name,
    })),
    // US daylight time: second Sunday of March to first Sunday of November.
    { at: nthWeekday(yr, 3, 0, 2), name: 'DST begins' },
    { at: nthWeekday(yr, 11, 0, 1), name: 'DST ends' },
  ]);
  // A moment in the sky, as the calendar day it falls on here.
  const dayHere = (moment) => { const q = tzParts(moment, TZ); return utc(q.y, q.mo, q.d); };
  for (const m of moons) all.push({ at: dayHere(m.at), name: `${m.name} moon` });
  all.push([y, y + 1].flatMap(seasonsOf)
    .map(s => ({ at: dayHere(s.at), name: s.name })).find(s => s.at >= today));
  return all.filter(e => e.at >= today).sort((a, b) => a.at - b.at).slice(0, count)
    .map(e => ({
      date: `${MONTHS[e.at.getUTCMonth()].slice(0, 3)} ${e.at.getUTCDate()}`,
      name: e.name,
      days: Math.round((e.at - today) / 864e5),
    }));
}

/** Month grid, Sunday-first, zero-padded to whole weeks. */
function monthGrid(y, m) {
  const first = dayOf(utc(y, m, 1));                   // Sun = 0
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
const peak = (list, key) => {
  const v = list.map(p => p[key]).filter(x => x != null && isFinite(x));
  return v.length ? Math.max(...v) : null;
};

/** Strongest wind and gust in the four hours from `iso`, from the over-water model
 *  Marine uses, so the two pages cannot disagree. Direction goes with the wind. */
function windOver(wf, iso) {
  const t0 = Date.parse(iso);
  const hrs = !ok(wf) || !Array.isArray(wf.periods) ? [] : wf.periods.filter(p => {
    const t = Date.parse(p.time_utc);
    return t >= t0 && t < t0 + 4 * 36e5;
  });
  const kt = peak(hrs, 'wind_kt'), gust = peak(hrs, 'gust_kt');
  return { kt, gust: gust == null || kt == null ? null : Math.max(gust, kt),
           deg: hrs.find(p => p.wind_kt === kt)?.dir_deg ?? null };
}

/** Six 4-hour blocks covering the next day, from the worker's hourly series. */
function forecastBlocks(hourly, wf) {
  if (!ok(hourly) || !Array.isArray(hourly.periods)) return [];
  const out = [];
  for (let i = 1; i < hourly.periods.length && out.length < 6; i += 4) {
    const p = hourly.periods[i];
    if (!p) break;
    out.push({
      t: (p.time_local || '').split(', ')[1]?.replace(':00', '') ?? EM,
      temp: n0(p.temp_f),
      // Like Marine's blocks: the highest of the hours each one covers, so a peak
      // between two samples is never missed. Temperature is for the hour named.
      rain: peak(hourly.periods.slice(i, i + 4), 'precip_pct'),
      ...windOver(wf, p.time_utc),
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
  const dowIndex = dayOf(today);                       // Sun = 0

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
    months: [0, 1].map(n => {
      const f = utc(p.y, p.mo + n, 1), y = f.getUTCFullYear(), m = f.getUTCMonth() + 1;
      return { name: MONTHS[m - 1], year: y, grid: monthGrid(y, m), holidays: holidaysIn(y, m) };
    }),
    dates: datesAhead(today, moonAhead(moon, now)),
    wx: {
      temp: n0(air?.temperature_f),
      cond: firstHour?.short_forecast || EM,
      high: n0(air?.high_f), low: n0(air?.low_f),
      // Observed so far today, never a forecast, so the template always says "so
      // far". partial_day used to decide that, but it was false at 17:32 with the
      // day still running, and the label then read like a forecast high.
      wind: d?.wind?.speed_kt == null ? EM : kn(d.wind.speed_kt),
      gust: d?.wind?.gust_kt == null ? null : kn(d.wind.gust_kt),
      from: d?.wind?.direction_cardinal || null,
      rh: air?.humidity_pct == null ? EM : `${Math.round(air.humidity_pct)}%`,
      dew: n0(air?.dew_point_f),
      pressure: n2(pr?.inHg), ptrend: trendWord(pr?.trend),
      aqi: ok(aq) ? n0(aq.current) : EM,
      aqiBand: ok(aq) ? (shortBand(aq.band) || EM) : 'n/a',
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
    fc: forecastBlocks(d?.hourly, d?.wind_forecast),
    sun: { rise: hhmm(sun?.sunrise_local), set: hhmm(sun?.sunset_local), daylight },
    moon: {
      label: moon?.label || EM,
      illum: moon?.illumination_pct == null ? null : Math.round(moon.illumination_pct),
      // phase is cycle position (0 = new, .5 = full), not illumination: it only
      // picks which limb is lit. The disc itself comes from illumination_pct.
      waxing: moon?.phase != null ? moon.phase < 0.5 : true,
      ahead: moonAhead(moon, now).map(m => ({ name: m.name.toLowerCase(), date: m.date })),
    },
    quote,
  };
}
