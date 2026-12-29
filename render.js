#!/usr/bin/env node
/* Renders a Kindle dashboard to a 1072x1448 grayscale PNG.
 *
 *   node render.js                        fetch live, write out/dashboard.png
 *   node render.js --target daily         the daily dashboard -> out/daily.png
 *   node render.js --fixture f.json       render from a saved payload (offline)
 *   node render.js --out path.png         choose the output path
 *   node render.js --keep-html            leave the populated HTML for debugging
 *   node render.js --save-fixture f.json  stash the live payload for later
 *
 * Two dashboards share this file on purpose. Everything below the view model
 * -- the Chrome invocation, the data-render guard, the canvas-size check, the
 * 16-grey reduction, the manifest -- is failure-handling that took real
 * incidents to get right. A second copy would be a second thing to forget to
 * fix. Only the parts that genuinely differ live in TARGETS.
 *
 * Failure policy: if anything upstream breaks we exit non-zero WITHOUT touching
 * the existing PNG. A stale dashboard that says so beats a blank or broken one.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, statSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import sharp from 'sharp';
import { derive } from './src/derive.js';
import { deriveDaily } from './src/daily-derive.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, 'src');
const WIDTH = 1072, HEIGHT = 1448;
const DEFAULT_SOURCE = 'https://robn4-dashboard.chenrisius.workers.dev';
const DATA_SOURCE = process.env.ROBN4_URL || 'https://robn4-weather.chenrisius.workers.dev/';

/* ---------- targets ----------
 * `vital` is the fail-closed guard: it returns the handful of values without
 * which the page would be a frame full of dashes. Each dashboard has its own,
 * because they are about different things -- the marine one is worthless
 * without water, the daily one is worthless without weather, and its calendar
 * half is computed locally and cannot fail at all.
 */
const TARGETS = {
  marine: {
    file: 'dashboard.png',
    template: 'template.html',
    build: (payload, now) => derive(payload, now),
    vital: (v) => [v.air?.temp, v.wind?.kt, v.tide?.level],
    vitalNote: 'air/wind/tide all empty',
    // When the wind was MEASURED. The device ages its badge from this, because a
    // render can already be 20 minutes behind the anemometer when it is made.
    obsAt: (p) => Math.floor(Date.parse(p?.feed_status?.last_obs_utc) / 1000),
    summary: (v) => `${v.air.temp}F ${v.wind.kt}kt tide ${v.tide.level}ft`,
    line: (v) => `${v.meta.weekday} ${v.meta.dateFull} ${v.meta.clock} · ` +
                 `${v.air.temp}°F · ${v.wind.kt} kt · tide ${v.tide.level} ft · ${v.station.chip}`,
  },
  daily: {
    file: 'daily.png',
    template: 'daily-template.html',
    build: (payload, now) => deriveDaily(payload, now,
      JSON.parse(readFileSync(join(SRC, 'daily.config.json'), 'utf8'))),
    vital: (v) => [v.wx?.temp, v.fc?.length ? 'fc' : null],
    vitalNote: 'no temperature and no hourly forecast',
    summary: (v) => `${v.meta.weekday} ${v.wx.temp}F ${v.habits.length} habits`,
    line: (v) => `${v.meta.weekday} ${v.meta.dateFull} · day ${v.meta.doy}/${v.meta.daysInYear} · ` +
                 `week ${v.meta.isoWeek}/${v.meta.weeksInYear} · ${v.wx.temp}°F · ` +
                 `${v.holiday ? v.holiday.name + ' ' + v.holiday.away : 'no holiday'}`,
  },
};

/* ---------- args ---------- */
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt  = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i+1] ? argv[i+1] : dflt; };
const TARGET_NAME = opt('--target', 'marine');
const TARGET = TARGETS[TARGET_NAME];
if (!TARGET) {
  console.error(`RENDER FAILED: unknown --target "${TARGET_NAME}" (have: ${Object.keys(TARGETS).join(', ')})`);
  process.exit(1);
}
const OUT = resolve(opt('--out', join(HERE, 'out', TARGET.file)));

/* ---------- chrome ---------- */
function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('No Chrome/Chromium found. Set CHROME_BIN to a browser binary.');
}

/* ---------- fetch ---------- */
async function loadPayload() {
  const fixture = opt('--fixture', null);
  if (fixture) {
    console.log(`source: fixture ${fixture}`);
    return JSON.parse(readFileSync(resolve(fixture), 'utf8'));
  }
  console.log(`source: ${DATA_SOURCE}`);
  const ctl = AbortSignal.timeout(30_000);
  const res = await fetch(DATA_SOURCE, { signal: ctl, headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`worker returned HTTP ${res.status}`);
  const json = await res.json();
  if (json.ok === false) throw new Error(`worker reported ok:false (${json.error ?? 'no detail'})`);
  const save = opt('--save-fixture', null);
  if (save) { mkdirSync(dirname(resolve(save)), { recursive: true }); writeFileSync(resolve(save), JSON.stringify(json, null, 2)); console.log(`fixture saved: ${save}`); }
  return json;
}

/* ---------- clock ---------- */
// A fixture is one saved moment, so it is drawn at that moment. Against today's
// clock its tides and forecasts are in the past and the page quietly drops them.
// Only --fixture gets this: a live payload is always judged by the real time, or
// a dead feed would look fresh.
function clockFor(payload) {
  const saved = opt('--fixture', null) ? new Date(payload?.updated ?? NaN) : null;
  if (!saved || Number.isNaN(saved.getTime())) return new Date();
  console.log(`clock: ${saved.toISOString()} (saved with the fixture)`);
  return saved;
}

/* ---------- render ---------- */
async function main() {
  const t0 = Date.now();
  const payload = await loadPayload();
  const view = TARGET.build(payload, clockFor(payload));

  // Sanity: refuse to publish a page whose headline data is all missing.
  const vital = TARGET.vital(view).filter(v => v && v !== '—');
  if (vital.length === 0)
    throw new Error(`no vital data derived (${TARGET.vitalNote}) — refusing to render`);

  const template = readFileSync(join(SRC, TARGET.template), 'utf8');
  const marker = 'window.__DATA__ = null;';
  if (!template.includes(marker)) throw new Error('template is missing the __DATA__ injection marker');
  const html = template
    .replace(marker, 'window.__DATA__ = ' + JSON.stringify(view) + ';')
    .replace('<body>', '<body class="shot">');

  // Written into src/ so the relative font URLs resolve.
  const tmpHtml = join(SRC, '_render.html');
  writeFileSync(tmpHtml, html);

  mkdirSync(dirname(OUT), { recursive: true });
  const tmpPng = OUT + '.tmp.png';

  let dom = '';
  try {
    // --dump-dom rides along with --screenshot, so one Chrome run gives us both
    // the image and the page's self-reported status.
    dom = execFileSync(findChrome(), [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-sandbox',
      '--force-device-scale-factor=1',
      '--user-data-dir=' + join(process.env.TMPDIR || '/tmp', 'robn4-chrome'),
      '--default-background-color=FFFFFFFF',
      '--virtual-time-budget=5000',
      `--window-size=${WIDTH},${HEIGHT}`,
      `--screenshot=${tmpPng}`,
      '--dump-dom',
      'file://' + tmpHtml,
    ], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 }).toString();
  } catch (e) {
    throw new Error('chrome screenshot failed: ' + (e.stderr?.toString().trim().split('\n').pop() || e.message));
  }
  if (!existsSync(tmpPng)) throw new Error('chrome produced no file');

  // The template sets data-render once its script completes. Without this check
  // a mid-script exception yields a half-populated page that screenshots fine.
  if (dom.includes('data-render="error"')) {
    const m = dom.match(/RENDER ERROR: ([^<]+)/);
    throw new Error('template script threw: ' + (m ? m[1].trim() : 'unknown'));
  }
  if (!dom.includes('data-render="ok"'))
    throw new Error('template script did not complete (no data-render marker)');

  const raw = sharp(tmpPng);
  const meta = await raw.metadata();
  if (meta.width !== WIDTH || meta.height !== HEIGHT)
    throw new Error(`wrong canvas: got ${meta.width}x${meta.height}, want ${WIDTH}x${HEIGHT}`);

  // 16 grey levels == the panel's actual depth. No dithering: the page is almost
  // entirely pure black and white, and dithering would fuzz the type.
  const rgbBytes = statSync(tmpPng).size;
  await sharp(tmpPng)
    .grayscale()
    .png({ compressionLevel: 9, palette: true, colors: 16, dither: 0 })
    .toFile(tmpPng + '.gray');

  renameSync(tmpPng + '.gray', OUT);
  unlinkSync(tmpPng);
  if (!flag('--keep-html')) unlinkSync(tmpHtml);

  const outBytes = statSync(OUT).size;

  // Sidecar manifest. The Kindle fetches this (~300 bytes) first: it says whether
  // the PNG changed, so an unchanged dashboard costs no image download, and it
  // carries the render time so the device can judge staleness without trusting
  // its own clock against an HTTP header.
  //
  // `sha256` is what actually answers "did the picture change". rendered_at
  // moves every 15 minutes whether or not a single pixel did, and the daily
  // dashboard has no clock on it -- its view model is a pure function of the
  // payload and the calendar date -- so overnight it can render byte-identical
  // for hours. Comparing render times there would spend ~48 KB of wifi per
  // check to redraw the same image.
  const sha256 = createHash('sha256').update(readFileSync(OUT)).digest('hex');
  // Omitted, never null, when unknown: the plugin persists the manifest.
  const obsAt = TARGET.obsAt?.(payload);
  const manifest = {
    rendered_at: Math.floor(Date.now() / 1000),
    rendered_iso: new Date().toISOString(),
    ...(Number.isFinite(obsAt) ? { obs_at: obsAt } : {}),
    width: WIDTH, height: HEIGHT, bytes: outBytes, sha256,
    image: OUT.split('/').pop(),
    worker_version: payload?.version ?? null,
    feed_level: payload?.feed_status?.level ?? null,
    summary: TARGET.summary(view),
  };
  const manifestPath = OUT.replace(/\.png$/, '') + '.json';
  writeFileSync(manifestPath, JSON.stringify(manifest));

  // Viewer page, so the deployed root is something to look at rather than a 404.
  // Static and copied verbatim: it reads the manifest client-side, so it never
  // needs regenerating and can't go stale against the image beside it.
  const viewer = join(HERE, 'web', 'index.html');
  if (existsSync(viewer)) copyFileSync(viewer, join(dirname(OUT), 'index.html'));

  console.log(`rendered: ${OUT} (${TARGET_NAME})`);
  console.log(`  manifest: ${manifestPath} (${statSync(manifestPath).size} B)`);
  console.log(`  ${WIDTH}x${HEIGHT} · ${(rgbBytes/1024).toFixed(0)} KB rgb -> ${(outBytes/1024).toFixed(0)} KB gray16 ` +
              `(-${Math.round((1 - outBytes/rgbBytes) * 100)}%)`);
  console.log(`  ${TARGET.line(view)}`);
  console.log(`  ${Date.now() - t0} ms`);
}

main().catch(err => {
  console.error('RENDER FAILED: ' + err.message);
  console.error('previous output left untouched');
  process.exit(1);
});
