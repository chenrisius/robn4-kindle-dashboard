/* Synthesises worker payloads for states we can't wait around for:
   a dead feed, an active marine alert, and a stale station. */
import { readFileSync, writeFileSync } from 'node:fs';
const base = JSON.parse(readFileSync('fixtures/live.json', 'utf8'));
const clone = () => JSON.parse(JSON.stringify(base));

/* 1. Half the upstreams down, nulls everywhere they're allowed */
const degraded = clone();
degraded.visibility = { available: false };
degraded.tide = { available: false };
degraded.current = { available: false };
degraded.forecast = { available: false };
degraded.wind_forecast = { available: false };
degraded.uv = { available: false };
degraded.aqi = { available: false };
degraded.air = { temperature_f: 57.7, dew_point_f: null, humidity_pct: null, high_f: null, low_f: null };
degraded.pressure = { mb: null, inHg: null, trend: null };
degraded.moon = { phase: 0.62, illumination_pct: 91, label: 'Waning Gibbous' };
writeFileSync('fixtures/test-degraded.json', JSON.stringify(degraded, null, 2));

/* 2. Active small craft advisory + stale feed + waning moon, with the longest
      marine rows: a wind that shifts, an occasional sea, and text past two lines */
const alert = clone();
alert.alerts = { available: true, count: 2,
  alerts: [{ event: 'Small Craft Advisory' }, { event: 'Gale Watch' }] };
// The reading really is 73 minutes old, so the time beside the badge agrees with it.
const lastObs = new Date(Date.parse(base.updated) - 73 * 60e3);
alert.feed_status = { ...base.feed_status, level: 'stale', fresh: false, stale: true, age_minutes: 73,
  last_obs_utc: lastObs.toISOString(),
  last_obs_local: lastObs.toLocaleString('en-US', { timeZone: 'America/New_York',
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) };
alert.wind = { ...base.wind, speed_kt: 27.4, gust_kt: 38.2, beaufort_force: 7,
               beaufort_desc: 'Near Gale', direction_deg: 51, direction_cardinal: 'NE' };
alert.moon = { ...base.moon, phase: 0.78, illumination_pct: 64, label: 'Waning Gibbous' };
const nights = [
  { text: 'NE winds 20 to 25 kt with gusts up to 40 kt, becoming E 25 to 30 kt after midnight. ' +
          'Waves 3 to 5 ft, occasionally to 7 ft. Rain. Patchy fog late. Vsby 1 to 3 nm.',
    wind: { dir: 'NE', kt_low: 20, kt_high: 25 }, wind_peak: { dir: 'E', kt_low: 25, kt_high: 30 }, gust_kt: 40,
    waves: { ft_low: 3, ft_high: 5 }, waves_peak: { ft_low: 3, ft_high: 5 }, waves_occasional_ft: 7 },
  { text: 'E winds around 15 kt. Waves around 2 ft. Showers likely.',
    wind: { dir: 'E', kt_low: 15, kt_high: 15 }, wind_peak: { dir: 'E', kt_low: 15, kt_high: 15 }, gust_kt: null,
    waves: { ft_low: 2, ft_high: 2 }, waves_peak: { ft_low: 2, ft_high: 2 }, waves_occasional_ft: null },
];
alert.forecast.periods = base.forecast.periods.map((p, i) => ({ ...p, ...nights[i] }));
writeFileSync('fixtures/test-alert.json', JSON.stringify(alert, null, 2));

/* 3. Worst case: worker answers but says almost nothing */
writeFileSync('fixtures/test-empty.json', JSON.stringify({ ok: true, version: base.version, updated: base.updated,
  air: { temperature_f: 41 }, wind: {}, tide: { available: false } }, null, 2));

console.log('wrote 3 test fixtures');
