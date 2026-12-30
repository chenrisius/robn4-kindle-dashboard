/* Worker JSON -> view model for the Kindle dashboard template.
 *
 * Every accessor is defensive: the worker marks whole sections with
 * `available:false`, and any field may be null. Nothing in here throws;
 * missing values become EM ("—") so a dead upstream section degrades to a
 * labelled gap instead of killing the render.
 */

export const TZ = 'America/New_York';
const EM = '—';

/* ---------- timezone helpers (no dependencies) ---------- */

export function tzParts(date, tz = TZ) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const p = {};
  for (const part of dtf.formatToParts(date)) if (part.type !== 'literal') p[part.type] = part.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

function tzOffsetMs(date, tz = TZ) {
  const p = tzParts(date, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - date.getTime();
}

/** Build a Date from wall-clock components in `tz`. Iterates to settle DST. */
function fromLocal(y, mo, d, h, mi, tz = TZ) {
  let ts = Date.UTC(y, mo, d, h, mi);
  for (let i = 0; i < 2; i++) ts = Date.UTC(y, mo, d, h, mi) - tzOffsetMs(new Date(ts), tz);
  return new Date(ts);
}

const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];

/* Weeks run Sunday to Saturday, as the Daily calendars draw them, and week 1 is the
 * one holding 1 January. Both dashboards import these so they can never disagree.
 *
 * They used to be blocks of seven days from 1 January. In 2026 that made weeks start
 * on a Thursday, so 29 December read "52 of 53" in the last week on the calendar.
 *
 * Not ISO-8601: under ISO, 1 Jan 2027 falls in 2026-W53, so New Year's Day would read
 * "Week 53". The first and last weeks are usually short, so a year has 53 of them, or
 * 54 when a leap year starts on a Saturday (2028).
 */
const jan1Dow = (y) => new Date(Date.UTC(y, 0, 1)).getUTCDay();          // Sun = 0
export const weekOfYear  = (y, dayOfYear) => Math.ceil((dayOfYear + jan1Dow(y)) / 7);
export const weeksOfYear = (y, daysInYear) => Math.ceil((daysInYear + jan1Dow(y)) / 7);

/** Parse the worker's "Nov 11, 6:39 AM" local strings. Year is inferred from `ref`. */
export function parseLocal(str, ref = new Date(), tz = TZ) {
  if (!str || typeof str !== 'string') return null;
  const m = str.match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].toLowerCase());
  if (mo < 0) return null;
  let h = +m[3] % 12;
  if (/PM/i.test(m[5])) h += 12;
  const refY = tzParts(ref, tz).y;
  let dt = fromLocal(refY, mo, +m[2], h, +m[4], tz);
  // the string carries no year: snap to whichever year puts it nearest `ref`
  const HALF_YEAR = 182 * 864e5;
  if (dt - ref > HALF_YEAR) dt = fromLocal(refY - 1, mo, +m[2], h, +m[4], tz);
  else if (ref - dt > HALF_YEAR) dt = fromLocal(refY + 1, mo, +m[2], h, +m[4], tz);
  return dt;
}

/** Prefer the unambiguous *_utc field; fall back to parsing *_local. */
function when(obj, base, ref) {
  if (!obj) return null;
  const utc = obj[base + '_utc'];
  if (utc) { const d = new Date(utc); if (!isNaN(d)) return d; }
  return parseLocal(obj[base + '_local'], ref);
}

const hm = (d) => {
  if (!d || isNaN(d)) return EM;
  const p = tzParts(d);
  return String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0');
};

/** Fractional hours past local midnight, for positioning on the 24 h band. */
const hourOf = (d) => { if (!d || isNaN(d)) return null; const p = tzParts(d); return p.h + p.mi / 60; };

const dur = (ms) => {
  if (ms == null || !isFinite(ms)) return EM;
  const sign = ms < 0 ? '-' : '';
  const t = Math.abs(Math.round(ms / 60000));
  return `${sign}${Math.floor(t / 60)}h ${String(t % 60).padStart(2, '0')}m`;
};

const n1 = (v) => (v == null || !isFinite(v)) ? EM : (Math.round(v * 10) / 10).toFixed(1);
const n2 = (v) => (v == null || !isFinite(v)) ? EM : v.toFixed(2);
const n0 = (v) => (v == null || !isFinite(v)) ? EM : String(Math.round(v));
const ok  = (sec) => sec && sec.available !== false;

/* ---------- index scales ---------- */
/* Segment widths are PROPORTIONAL to the real band ranges, so a linear marker
   position is honest. Equal-width segments would misplace every value. */
const UV_MAX = 12;
const UV_BANDS  = [{ w: 3, h: 0 }, { w: 3, h: 1 }, { w: 2, h: 2 }, { w: 3, h: 3 }, { w: 1, h: 4 }];
const AQI_MAX = 300;
const AQI_BANDS = [{ w: 50, h: 0 }, { w: 50, h: 1 }, { w: 50, h: 2 }, { w: 50, h: 3 }, { w: 100, h: 4 }];
const WIND_MODEL = { open_meteo_hourly: 'Open-Meteo model' };
const markerPct = (v, max) => v == null ? 0 : Math.min(Math.max(v / max, 0.025), 1) * 100;

/* ---------- alerts ----------
 * The bar has room for one headline, so it must be the worst one, not whichever
 * the feed listed first. Deterministic: product class first, then the hazard
 * within it. A Gale Watch outranks a Small Craft Advisory because the hazard it
 * names is worse; the others are still named beside it, so nothing is hidden. */
const ALERT_CLASS = [/\bwarning\b/i, /\bwatch\b/i, /\badvisory\b/i];
const ALERT_HAZARD = [/tornado/i, /hurricane/i, /special marine/i, /tropical storm/i,
                      /\bstorm\b/i, /gale/i, /small craft/i];
function alertRank(name) {
  const at = (list) => { const i = list.findIndex(re => re.test(name)); return i < 0 ? list.length : i; };
  return at(ALERT_CLASS) * 100 + at(ALERT_HAZARD);
}

/** null means the feed answered and said "none". Anything else must be drawn:
 *  a dead alerts feed and a quiet harbour used to look identical. */
function deriveAlerts(al) {
  const list = Array.isArray(al?.alerts) ? al.alerts : null;
  if (!ok(al) || (al.count == null && !list))
    return { unknown: true, headline: 'ALERTS UNAVAILABLE', detail: 'feed down · check NWS before sailing' };
  const count = Math.max(al.count ?? 0, list?.length ?? 0);
  if (count === 0) return null;
  const names = [...new Set((list ?? []).map(a => a?.event || 'Unnamed alert'))]
    .sort((a, b) => alertRank(a) - alertRank(b));
  const rest = names.slice(1);
  return {
    count,
    headline: (names[0] ?? 'Active alert').toUpperCase(),
    detail: rest.length ? `also ${rest.join(', ')}` : count > 1 ? `+${count - 1} more active` : 'active now'
  };
}

/* ---------- main ---------- */

/** Air-quality and UV bands, short enough for a narrow box. */
export const shortBand = (b) => b == null ? EM
  : /sensitive/i.test(b) ? 'Sens. groups' : String(b).replace(/^very /i, 'V. ');

/** The next full and new moon, soonest first. Both dashboards use it: each used to
 *  put the full moon first even when the new one was sooner. */
export function moonAhead(mo, now = new Date()) {
  return [['Full', 'next_full'], ['New', 'next_new']]
    .map(([name, key]) => ({ name, at: when(mo, key, now), date: mo?.[`${key}_local`]?.split(',')[0] }))
    .filter(m => m.at && m.date)
    .sort((a, b) => a.at - b.at);
}

/** Today's sun times, for the whole of today. Computed (the NOAA solar equations),
 *  because in the evening the worker moves on to tomorrow and stops sending today's.
 *  Seen from Robbins Reef Light, where ROBN4 is. */
const SITE = { lat: 40.657, lon: -74.065 };
export function sunToday(now = new Date()) {
  const p = tzParts(now), R = Math.PI / 180;
  const noon = Date.UTC(p.y, p.mo - 1, p.d, 12) - SITE.lon * 240e3;      // four minutes a degree
  /** When the sun's centre is `zenith` degrees from overhead, before or after noon. */
  const at = (zenith, side) => {
    let t = noon;
    for (let i = 0; i < 4; i++) {                        // the sun moves a little by then, so settle on it
      const T = (t / 864e5 + 2440587.5 - 2451545) / 36525;
      const L = 280.46646 + T * (36000.76983 + T * 0.0003032);
      const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * R;
      const e = 0.016708634 - T * 0.000042037;
      const C = (1.914602 - T * 0.004817) * Math.sin(M) + 0.019993 * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
      const om = (125.04 - 1934.136 * T) * R;
      const lam = (L + C - 0.00569 - 0.00478 * Math.sin(om)) * R;
      const eps = (23.439291 - 0.0130042 * T + 0.00256 * Math.cos(om)) * R;
      const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
      const y = Math.tan(eps / 2) ** 2, L2 = 2 * L * R;
      const eot = 4 / R * (y * Math.sin(L2) - 2 * e * Math.sin(M) + 4 * e * y * Math.sin(M) * Math.cos(L2)
        - y * y / 2 * Math.sin(2 * L2) - 1.25 * e * e * Math.sin(2 * M));        // minutes
      const ha = Math.acos(Math.cos(zenith * R) / (Math.cos(SITE.lat * R) * Math.cos(dec))
        - Math.tan(SITE.lat * R) * Math.tan(dec)) / R;
      t = noon - eot * 6e4 + side * ha * 240e3;
    }
    return new Date(Math.round(t / 6e4) * 6e4);
  };
  // 90.833 is the top edge of the sun on the horizon, with refraction.
  return { rise: at(90.833, -1), set: at(90.833, 1), dawn: at(96, -1), civil: at(96, 1), naut: at(102, 1) };
}

export function derive(d, now = new Date()) {
  const out = {};
  const P = tzParts(now);

  /* --- date / time --- */
  const startOfYear = Date.UTC(P.y, 0, 1);
  const todayUTC = Date.UTC(P.y, P.mo - 1, P.d);
  const dayOfYear = Math.round((todayUTC - startOfYear) / 864e5) + 1;
  const daysInYear = ((P.y % 4 === 0 && P.y % 100 !== 0) || P.y % 400 === 0) ? 366 : 365;
  const daysLeft = daysInYear - dayOfYear;
  const weekNo = weekOfYear(P.y, dayOfYear);

  const fmt = (o) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, ...o }).format(now);
  out.meta = {
    weekday:  fmt({ weekday: 'long' }).toUpperCase(),
    dateFull: `${P.d} ${fmt({ month: 'long' })} ${P.y}`,
    // carries the full year-progress text, so the 52-week tick strip can be
    // dropped for the wind forecast without losing any actual information
    metaLine: `Week ${weekNo} · Day ${dayOfYear} · ${daysLeft} day${daysLeft === 1 ? '' : 's'} / ` +
              `${(daysLeft / 7).toFixed(1)} weeks left in ${P.y}`,
    clock:    hm(now),
    updated:  `updated ${hm(when(d, 'updated', now) || new Date(d?.updated ?? now))}`
  };

  /* --- station + feed freshness --- */
  const st = d?.station, fs = d?.feed_status;
  out.station = {
    line: st ? `${st.id ?? EM} · ${st.name ?? EM} · obs ${hm(when(fs, 'last_obs', now))}` : EM,
    chip: fs ? `${(fs.level ?? '').toUpperCase() || 'UNKNOWN'} ${fs.age_minutes ?? EM}M` : 'NO FEED',
    stale: !(fs?.fresh)
  };

  /* --- air --- */
  const a = d?.air;
  out.air = {
    temp: n0(a?.temperature_f),
    high: n0(a?.high_f), highTime: hm(parseLocal(a?.high_time_local, now)),
    low:  n0(a?.low_f),  lowTime:  hm(parseLocal(a?.low_time_local, now)),
    dew:  n0(a?.dew_point_f), rh: n0(a?.humidity_pct)
  };

  /* --- wind --- */
  const w = d?.wind;
  out.wind = {
    // No decimal from 100 kt: it pushed "F12 hurricane force" 51px off the page.
    kt: w?.speed_kt >= 99.95 ? n0(w.speed_kt) : n1(w?.speed_kt), gust: n1(w?.gust_kt),
    cardinal: w?.direction_cardinal ?? EM, deg: n0(w?.direction_deg),
    // the arrow points DOWNWIND; the label says where it blows FROM
    // No direction means no arrow: defaulting to 0 drew a confident northerly.
    arrowDeg: w?.direction_deg != null ? w.direction_deg + 180 : null,
    // "F4" not "Force 4": standard shorthand, and it buys the ~60px that lets the
    // full descriptor fit at every force ("F4 moderate breeze", "F12 hurricane force")
    beaufort: w?.beaufort_force != null
      ? `F${w.beaufort_force} ${String(w.beaufort_desc ?? '').toLowerCase()}`.trim() : EM
  };

  /* --- pressure / visibility / water --- */
  const pr = d?.pressure, vis = d?.visibility, wa = d?.water;
  // The strip carries five cells now (UV and AQI joined it), so every trailing
  // string is cut to the bone: the trend becomes an arrow, water drops its source.
  // The rapid pair was missing, so the arrow vanished exactly when the pressure
  // was moving fastest. An unrecognised word prints "?" rather than nothing.
  const TREND = { falling: '↓', rising: '↑', steady: '→',
                  falling_rapidly: '↓↓', rising_rapidly: '↑↑' };
  out.strip = {
    pressV: n0(pr?.mb),
    // inHg dropped: five cells in 984px can't carry it. mb + trend arrow is the
    // reading you act on; the absolute inHg value is a lookup, not a glance.
    pressX: pr ? `mb ${pr.trend ? (TREND[pr.trend] ?? '?') : ''}`.trim() : EM,
    visV: ok(vis) ? n1(vis.nm) : EM,
    visX: ok(vis) ? `nm · ${vis.station ?? EM}` : 'n/a',
    waterV: wa?.temperature_f != null ? n1(wa.temperature_f) + '°' : EM,
    waterX: ''
  };

  /* --- moon --- */
  const mo = d?.moon;
  out.moon = {
    // `phase` is cycle position (0=new, .5=full), NOT illumination.
    // The disc must be drawn from illumination_pct; phase only picks the limb.
    illum: mo?.illumination_pct ?? null,
    waxing: mo?.phase != null ? mo.phase < 0.5 : true,
    label: mo?.label ? `${mo.label} · ${mo.illumination_pct ?? EM}%` : EM,
    rise: hm(when(mo, 'moonrise', now)), set: hm(when(mo, 'moonset', now)),
    next: moonAhead(mo, now).map(m => `${m.name} moon ${m.date}`)[0] ?? EM
  };

  /* --- sun --- */
  const { rise: sr, set: ss, dawn, civil: civ, naut: nau } = sunToday(now);
  const dayMs = ss - sr;
  out.sun = {
    rise: hm(sr), set: hm(ss), civil: hm(civ), naut: hm(nau),
    length: dur(dayMs), dark: dur(864e5 - dayMs)
  };

  /* --- 24 h daylight band --- */
  const hRise = hourOf(sr), hSet = hourOf(ss);
  out.band = {
    dawnCivil: hourOf(dawn), rise: hRise, set: hSet, civilEnd: hourOf(civ),
    noon: (hRise + hSet) / 2,
    now: P.h + P.mi / 60,
    riseLabel: `↑ ${hm(sr)}`, setLabel: `↓ ${hm(ss)}`
  };

  /* --- wind forecast ---
     25 hourly points of wind + gust. The gust spread is the informative part:
     14 kt steady and 14 kt gusting 32 are very different afternoons, so the
     chart carries both as an envelope rather than a single trace. */
  const wf = d?.wind_forecast;
  const wfPts = (ok(wf) && Array.isArray(wf.periods) ? wf.periods : [])
    .map(p => { const at = when(p, 'time', now); return at && !isNaN(at) ? {
      h: (at - now) / 36e5, at,
      kt: p.wind_kt, gust: (p.gust_kt != null && p.gust_kt > p.wind_kt) ? p.gust_kt : p.wind_kt,
      deg: p.dir_deg, card: p.dir_cardinal
    } : null; })
    .filter(p => p && p.kt != null && p.h >= -1.5 && p.h <= 24)
    .sort((x, y) => x.h - y.h);

  let pk = null;
  for (const p of wfPts) if (p.h >= 0 && (!pk || p.gust > pk.gust)) pk = p;

  // 12 two-hour blocks covering the next 24 h, snapped to whole clock hours so
  // the labels land on 20, 22, 00 ... rather than 19:39, 21:39.
  //
  // Each block reports the MAX wind and MAX gust inside its window, not a
  // sample at the boundary. Sampling every 2 h would silently drop a peak that
  // falls between samples, which on a wind forecast is the one thing you cannot
  // afford to lose.
  const BLOCK_H = 2, N_BLOCKS = 12;
  const startMs = Math.ceil(now.getTime() / 36e5) * 36e5;        // next whole hour
  const blocks = [];
  for (let i = 0; i < N_BLOCKS; i++) {
    const from = startMs + i * BLOCK_H * 36e5;
    const to = from + BLOCK_H * 36e5;
    const inBlock = wfPts.filter(p => p.at >= from && p.at < to);
    if (!inBlock.length) { blocks.push(null); continue; }
    let top = inBlock[0];
    for (const p of inBlock) if (p.kt > top.kt) top = p;
    const gust = Math.round(Math.max(...inBlock.map(p => p.gust)));
    blocks.push({
      label: hm(new Date(from)).slice(0, 2),
      // always one decimal, so the row reads as an aligned numeric column
      // rather than ragged "9 / 9.1 / 14 / 14.7"
      kt: Math.max(...inBlock.map(p => p.kt)).toFixed(1),
      gust,
      deg: top.deg, card: top.card,
      // Beaufort-aligned shading for the gust chip: F<4, F4, F5, F6, F7+.
      // Same hatch ramp as the moon and the daylight band - more ink, more wind.
      // Taken from the number printed, or a 16.5 reads "17" in the box for under 17.
      band: (function (g) {
        if (g < 11) return 0;
        if (g < 17) return 1;
        if (g < 22) return 2;
        if (g < 28) return 3;
        return 4;
      })(gust),
    });
  }

  out.windForecast = {
    available: blocks.filter(Boolean).length >= 3,
    // Whose forecast this is. It is a different source from the NWS text further
    // down the page and the two can disagree, so the strip has to say so.
    source: ok(wf) ? (WIND_MODEL[wf.source] ?? 'model') : '',
    blocks,
    peak: pk ? `peak gust ${n0(pk.gust)} kt ${hm(pk.at)}` : '',
    nowHour: P.h + P.mi / 60
  };

  /* --- UV / AQI --- */
  // The strip has room for a short word. "Unhealthy for Sensitive Groups" keeps the
  // half that tells it apart from plain "Unhealthy"; the number is beside it.
  const uv = d?.uv, aq = d?.aqi;
  out.uv = {
    value: ok(uv) ? n0(uv.current) : EM, band: ok(uv) ? shortBand(uv.band) : 'n/a',
    x: ok(uv) && uv.peak_today != null
       ? `peak ${n1(uv.peak_today)} · ${hm(parseLocal(uv.peak_time_local, now))}` : '',
    available: ok(uv), bands: UV_BANDS, marker: ok(uv) ? markerPct(uv.current, UV_MAX) : 0
  };
  out.aqi = {
    value: ok(aq) ? n0(aq.current) : EM, band: ok(aq) ? shortBand(aq.band) : 'n/a',
    x: ok(aq) ? `PM2.5 ${n0(aq.pm2_5)} · PM10 ${n1(aq.pm10)}` : '',
    available: ok(aq), bands: AQI_BANDS, marker: ok(aq) ? markerPct(aq.current, AQI_MAX) : 0
  };

  /* --- tide --- */
  const t = d?.tide;
  const sched = (ok(t) && Array.isArray(t.schedule_24h) ? t.schedule_24h : [])
    .map(e => ({ ...e, at: when(e, 'time', now) }))
    .filter(e => e.at && !isNaN(e.at))
    .sort((x, y) => x.at - y.at);

  out.tide = {
    available: ok(t),
    level: ok(t) ? n2(t.current_level_ft) : EM,
    state: ok(t) ? `${t.state ?? EM} ${t.state === 'flooding' ? '↑' : t.state === 'ebbing' ? '↓' : ''}`.trim() : EM,
    station: ok(t) ? (t.reference_station ?? 'The Battery') : 'The Battery',
    next: sched.slice(0, 3).map(e => ({
      k: (e.type ?? '').toUpperCase(),
      time: hm(e.at),
      ht: `${n2(e.height_ft)} ft`,
      countdown: (e.at - now) < 3 * 36e5 ? `in ${dur(e.at - now)}` : `+${dur(e.at - now)}`
    })),
    // curve: observed level now, then every extreme inside the next 24 h
    curve: [
      { h: 0, ft: t?.current_level_ft ?? null, type: 'now' },
      ...sched
        .map(e => ({ h: (e.at - now) / 36e5, ft: e.height_ft, type: (e.type ?? '')[0]?.toUpperCase(), time: hm(e.at) }))
        .filter(p => p.h > 0 && p.h <= 24 && p.ft != null)
    ].filter(p => p.ft != null)
  };

  /* --- tidal current (distinct from tide height) --- */
  const c = d?.current;
  out.current = ok(c) ? {
    text: `${n2(c.velocity_now_kt)} kt ${c.direction ?? ''} ${c.set_cardinal ?? ''}`.trim(),
    detail: [
      (c.state ?? '').replace(/_/g, ' '),
      c.next ? `${c.next.type ?? ''} ${hm(when(c.next, 'time', now))}` : null,
      c.after ? `${c.after.type ?? ''} ${hm(when(c.after, 'time', now))} at ${n1(c.after.velocity_kt)} kt` : null
    ].filter(Boolean).join(' · ')
  } : { text: EM, detail: 'unavailable' };

  /* --- marine forecast --- */
  const f = d?.forecast;
  // "around 2 ft" reaches us as low 2, high 2. It is one number, not "2–2".
  const span = (lo, hi) => lo != null && lo === hi ? `${hi}` : `${lo ?? EM}–${hi ?? EM}`;
  const speed = (lo, hi) => lo == null && hi == null ? EM : span(lo, hi);
  const chipWind = (p) => {
    // The PEAK step, not the first. `wind` is only how the period opens: "5 to 10
    // kt, increasing to 10 to 15" used to print a 5–10 chip.
    const w = p?.wind_peak ?? p?.wind;
    if (!w) return EM;
    // "Light and variable" has no numbers and no direction: one dash, not "—–— kt".
    if (!w.dir && w.kt_low == null && w.kt_high == null && !p.gust_kt) return EM;
    const base = `${w.dir ?? ''} ${speed(w.kt_low, w.kt_high)} kt`.trim();
    return p.gust_kt ? `${base} G${p.gust_kt}` : base;
  };
  const chipWave = (p) => {
    const { ft_low: lo, ft_high: hi } = p?.waves_peak ?? p?.waves ?? {};
    // "2 to 4 ft, occasionally to 5 ft": the worker keeps the 5 in a field of its
    // own, so a chip built from the range alone understates the sea.
    const occ = p?.waves_occasional_ft;
    const range = hi == null ? null : (lo == null || lo === 0) ? `≤${hi}` : span(lo, hi);
    const extra = occ != null && (hi == null || occ > hi) ? `occ ${occ}` : null;
    return range || extra ? `${[range, extra].filter(Boolean).join(' ')} ft` : EM;
  };
  out.marine = {
    available: ok(f),
    zone: ok(f) ? `${f.zone ?? ''} ${f.zone_name ?? ''}`.trim() : EM,
    issued: ok(f) && f.issue_time_text ? `issued ${hm(parseIssue(f.issue_time_text, now))}` : '',
    rows: (ok(f) && Array.isArray(f.periods) ? f.periods.slice(0, 2) : []).map(p => {
      const windChip = chipWind(p), waveChip = chipWave(p);
      return { name: p.name ?? EM, windChip, waveChip, text: dropRepeats(p.text, windChip, waveChip) };
    })
  };

  /* --- alerts --- */
  out.alerts = deriveAlerts(d?.alerts);

  /* --- footer --- */
  const seas = d?.seas;
  out.footer = [
    d?.version ? `robn4-weather v${d.version}` : 'robn4-weather',
    aq?.fallback_used && aq?.fallback_reason ? `AQI ${aq.provider ?? 'fallback'} (${String(aq.fallback_reason).replace(/unavailable/i, 'down')})` : null,
    (seas && seas.fresh === false && seas.age_minutes != null) ? `seas ${seas.age_minutes}m` : null
  ].filter(Boolean).join(' · ');

  return out;
}

/** Forecast text without the sentences its two chips already say in full.
 *  A sentence goes only if it matches one of these patterns from end to end AND
 *  spells the very chip on the row. Anything more ("becoming NW", "after
 *  midnight", a second range) fails the pattern and stays, because the chip shows
 *  only the peak. If nothing would be left the text stays whole: a blank there
 *  would read as missing data. */
export function dropRepeats(text, windChip, waveChip) {
  if (!text) return EM;
  const range = (lo, hi) => hi && hi !== lo ? `${lo}–${hi}` : lo;
  const asChip = (s) => {
    let m = s.match(/^([NSEW]{1,3}) winds (?:around )?(\d+)(?: to (\d+))? kt(?: with gusts up to (\d+) kt)?\.$/);
    if (m) return `${m[1]} ${range(m[2], m[3])} kt${m[4] ? ` G${m[4]}` : ''}`;
    m = s.match(/^(?:Waves|Seas) (\d+) ft or less\.$/);
    if (m) return `≤${m[1]} ft`;
    m = s.match(/^(?:Waves|Seas) (?:around )?(\d+)(?: to (\d+))? ft(?:, occasionally to (\d+) ft)?\.$/);
    return m ? `${range(m[1], m[2])}${m[3] ? ` occ ${m[3]}` : ''} ft` : null;
  };
  const kept = text.trim().split(/(?<=\.)\s+/).filter(s => {
    const c = asChip(s);
    return c == null || (c !== windChip && c !== waveChip);
  });
  return kept.length ? kept.join(' ') : text;
}

/** "608 PM EST Wed Nov 11 2026" -> Date */
function parseIssue(txt, ref) {
  const m = String(txt).match(/^(\d{3,4})\s*(AM|PM)\s+\w+\s+\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{4})/i);
  if (!m) return null;
  const raw = m[1].padStart(4, '0');
  let h = +raw.slice(0, 2) % 12;
  if (/PM/i.test(m[2])) h += 12;
  const mo = MONTHS.indexOf(m[3].toLowerCase());
  if (mo < 0) return null;
  return fromLocal(+m[5], mo, +m[4], h, +raw.slice(2));
}
